import { randomBytes } from 'node:crypto'
import { NOTICE } from '../../shared/calls.ts'
import { FIRST_ID, type Ring } from '../../shared/team.ts'
import type { PhoneChoice, PhoneOwned, PhoneStatus, PhoneTexting } from '../../shared/views.ts'
import { changed } from '../lib/bus.ts'
import { AppError, notConnected } from '../lib/errors.ts'
import { usedElsewhere } from '../lib/inside.ts'
import { twilioPair } from '../lib/keys.ts'
import { formatPhone } from '../lib/phone.ts'
import { getSetting, removeSetting, setSetting } from '../lib/settings.ts'
import { TwilioError, account, can, changeLine, changeState, defaultLine, getState, readyLines, readyState, request, saveState, sentTo, twilio, type Json, type Line, type PhoneState } from './twilio-api.ts'
import { numbersIn } from './twilio-a2p.ts'
import { MESSAGE_FUNCTION, SCRIPT, VOICE_FUNCTION, hoursSettings, ownSettings } from './twilio-function.ts'
import { hostFiles, remove, removeService, replaceFunctions, setVariables } from './twilio-hosting.ts'
import { monthlyPrice } from './twilio-numbers.ts'
import { alone as noTeam, can as mayDo, firstPerson, team } from '../services/members.ts'
import { forgetNumber, holderOf, personOf, keptHours, ringPlan, ringsOthers, setWhose, usedBy as usesOf, whoseNumber } from '../services/phone-numbers.ts'
import { textingOf as textingNow } from '../services/registration.ts'
import { dropWriter, forgetWriting, writerFor } from './twilio-transcripts.ts'

export const CONSOLE = 'https://1console.twilio.com'
const REGISTER = `${CONSOLE}/go?to=/account/__account__/us1/sms/regulatory-compliance/`

type Options = { voicemailGreeting: string; ringSeconds: number }
/** For all numbers. Each one can have its own greeting. */
export const getOptions = (): Options => ({ voicemailGreeting: 'Sorry we missed you. Please leave a message after the beep.', ringSeconds: 20, ...getSetting<Partial<Options>>('phone_settings') })
/** The one switch for all numbers, from before each had its own. Nobody changes it any more, and the numbers from back then go by it until somebody does. */
const oldRecord = () => !!getSetting<{ record?: boolean }>('phone_settings')?.record
export const isRecorded = (l: Pick<Line, 'record'>) => l.record ?? oldRecord()
/** What the other side hears about it, or would once it is switched on. The old switch said nothing. */
const noticeOf = (l: Line) => l.notice ?? (l.record || !isRecorded(l) ? NOTICE : '')

// ---- Greetings somebody spoke themselves ----
/** `url` is where Twilio plays it from, `sid` the service it lies in there, and `fileId` the copy to listen to here. `of`: for the one of a number, whose number it was then. */
export type Spoken = { fileId: string; seconds: number; url: string; sid: string; of?: string }
export const FOR_ALL = 'all'
/** By a number, by the id of a person, or for all numbers. */
export const greetings = () => getSetting<Record<string, Spoken>>('phone_greetings') ?? {}
/** A number's own greeting is that of whoever had it then. The next one does not get it, and it is there again when the number comes back. */
const ownSpoken = (number: string, all: Record<string, Spoken>) => (all[number]?.of === holderOf(number) ? all[number] : undefined)
const ownWritten = (l: Line) => (l.greetingOf === holderOf(l.number) ? l.greeting : undefined)
/** The number's own one, or else that of whose number it is. Without either the written one of the number counts, and then what is for all. */
const spokenFor = (number: string, all: Record<string, Spoken>): Spoken | undefined => ownSpoken(number, all) ?? all[personOf(number) ?? '']

/** What the last sync saw. Kept in memory because it changes every few seconds. */
export const health = { problem: null as string | null, lastSyncAt: null as number | null, needsKey: false }
export function setProblem(problem: string | null, needsKey = false) {
  if (health.problem === problem && health.needsKey === needsKey) return
  Object.assign(health, { problem, needsKey })
  changed('connections')
}

let busy = false
export const settingUp = () => busy
/** One change to the phone at a time, so a double click cannot set things up or buy them twice. */
export async function alone<T>(job: () => Promise<T>): Promise<T> {
  if (busy) throw new AppError('Still working on the last change. Give it a minute.', { status: 409, code: 'busy' })
  busy = true
  try { return await job() } finally { busy = false; changed('connections') }
}
export function linked(): PhoneState {
  const s = getState()
  if (!s) throw notConnected('phone')
  return s
}
export function lineOf(sid: string): Line {
  const line = linked().lines.find(l => l.sid === sid)
  if (!line) throw new AppError('That number is not in your CRM any more', { status: 404, code: 'not_found' })
  return line
}
/** The id of a number, for whoever only knows the number. */
export const sidOf = (sidOrNumber: string) => linked().lines.find(l => l.number === sidOrNumber)?.sid ?? sidOrNumber

// ---- Step 1: the account ----
export const connect = (sid: string, token: string) => alone(async () => {
  const { accountSid, authToken: pass } = twilioPair(sid, token), before = getState()
  if (before?.lines.length && before.accountSid !== accountSid) throw new AppError('Your numbers belong to another Twilio account. Disconnect that one first.', { status: 409 })
  const auth = { user: accountSid, pass }
  const info = await request(auth, 'GET', `${account({ accountSid })}.json`).catch(err => {
    if (err instanceof TwilioError && err.twilioCode === 20008) throw new AppError('Those are the test credentials, which cannot call or text anyone. Copy the live ones, under Workbench, Overview.', { code: 'wrong_token' })
    throw err instanceof TwilioError && err.twilioStatus === 401 ? new AppError('Twilio did not accept that pair. Copy the Account SID and the Auth Token again and make sure they come from the same account.', { code: 'wrong_token' }) : err
  })
  if (info.status !== 'active') throw new AppError(`This Twilio account is ${info.status}. Open Twilio to see why.`, { data: { link: CONSOLE } })
  if (info.type === 'Trial') throw new AppError('This is a trial account, and trials cannot make browser calls or send your own texts. Upgrade it in Twilio, then connect again.', { status: 409, code: 'trial', data: { link: CONSOLE } })
  const key = await request(auth, 'POST', 'https://iam.twilio.com/v1/Keys', { AccountSid: accountSid, FriendlyName: 'Homou on my computer' })
  // From here on only the key is used. The Auth Token is never stored. Numbers that were here already keep everything.
  saveState({ lines: [], ...(before?.accountSid === accountSid ? before : {}), accountSid, accountName: String(info.friendly_name ?? 'Twilio'), keySid: key.sid, keySecret: key.secret })
  setProblem(null)
})

// ---- Step 2: a number that is on the account ----
const isDemo = (url?: string) => !!url && url.includes('demo.twilio.com')
const hostOf = (url?: string) => URL.parse(url ?? '')?.hostname ?? ''
const isOurs = (url?: string, theirs: string[] = []) => /^https:\/\/crm-voice-/.test(url ?? '') && !theirs.includes(hostOf(url))
const othersIn = async (s: PhoneState, rows: Json[]) => (rows.some(n => isOurs(n.voice_url) && hostOf(n.voice_url) !== s.domain) ? (await usedElsewhere()).flatMap(u => u.voice ?? []) : [])
/** Who a number already works for, so it is never taken over by accident. */
function usedBy(n: Json, theirs: string[] = []): string | null {
  for (const url of [n.voice_url, n.sms_url] as string[]) {
    if (!url || isDemo(url) || isOurs(url, theirs)) continue
    if (theirs.includes(hostOf(url))) return 'another workspace'
    if (/leadconnector|msgsndr|gohighlevel/i.test(url)) return 'GoHighLevel'
    return URL.canParse(url) ? new URL(url).hostname : 'another tool'
  }
  return n.trunk_sid ? 'another phone system' : n.voice_application_sid || n.sms_application_sid ? 'another app' : null
}
export const listOwned = async (s: PhoneState) => (await twilio(s, 'GET', `${account(s)}/IncomingPhoneNumbers.json?PageSize=1000`)).incoming_phone_numbers as Json[]
/** Numbers on the account that are not used here. */
export async function ownedNumbers(): Promise<PhoneOwned[]> {
  const s = linked(), here = new Set(s.lines.map(l => l.number)), rows = (await listOwned(s)).filter(n => !here.has(n.phone_number)), theirs = await othersIn(s, rows)
  return rows.map(n => ({ sid: n.sid, phoneNumber: n.phone_number, sms: can(n, 'sms'), voice: can(n, 'voice'), usedBy: usedBy(n, theirs) }))
}

export const pickNumber = (sid: string, takeOver: boolean) => alone(async () => {
  if (!/^PN[0-9a-z]{32}$/i.test(sid)) throw new AppError('Pick a number from the list')
  const s = linked()
  const number = await twilio(s, 'GET', `${account(s)}/IncomingPhoneNumbers/${sid}.json`)
  const owner = takeOver ? null : usedBy(number, await othersIn(s, [number]))
  if (owner) throw new AppError(`${formatPhone(number.phone_number)} is set up for ${owner}. If you use it here, its calls will ring in this CRM instead of there.`, { status: 409, code: 'number_in_use', data: { usedBy: owner } })
  await setUp(number)
})
export const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

// ---- Step 3: point the number at the CRM, or put everything back ----
export const voiceUrl = (s: PhoneState) => `https://${s.domain}/voice`
/** Asked when the script does not answer. Scripts from before have no second one. */
export const messageUrl = (s: PhoneState) => (s.script === SCRIPT ? `https://${s.domain}/message` : undefined)
/** What stands behind the "?" says who rings and changes with every shift. The part before it says whether the calls of a number come here. */
const comesHere = (s: PhoneState, url?: string) => url?.split('?')[0] === voiceUrl(s)
const ringIn = (url?: string) => new URLSearchParams(url?.split('?')[1]).get('ring') ?? undefined
export const numberUrl = (s: PhoneState, sid: string) => `${account(s)}/IncomingPhoneNumbers/${sid}.json`
/** What the script has to know about recording a number, when that is not what the old switch says. */
const recordingOf = (l: Line) => ({ record: l.record || oldRecord() ? l.record : undefined, notice: isRecorded(l) ? l.notice : undefined })
const SOMETIMES = new RegExp(`^(${ownSettings('')}|${hoursSettings('')}|GREETING_URL$)`)
/** All that Twilio's script has to know. Numbers that differ from the rest get a variable of their own. */
function variables(s: PhoneState, o = getOptions()): Record<string, string> {
  const spoken = greetings(), own = s.lines.map(l => [ownSettings(l.number), JSON.stringify({ greeting: ownWritten(l), voicemail: l.toVoicemail, play: spokenFor(l.number, spoken)?.url, ...recordingOf(l) })]).filter(([, v]) => v !== '{}')
  const all: Record<string, string> = { ...(spoken[FOR_ALL] && { GREETING_URL: spoken[FOR_ALL].url }), CRM_NUMBER: defaultLine(s)?.number ?? s.lines[0]?.number ?? '', CRM_IDENTITY: s.identity!, GREETING: o.voicemailGreeting, RING_SECONDS: String(o.ringSeconds), RECORD_CALLS: String(oldRecord()), ...Object.fromEntries(own) }
  const named = new Set(s.lines.flatMap(l => [...(l.ring ?? '').matchAll(/p\d+h([a-z0-9]+)/g)].map(m => hoursSettings(m[1]))))
  let hours = Object.fromEntries(Object.entries(sentTo(s)).filter(([k]) => named.has(k)))
  for (const [short, line] of Object.entries(keptHours())) { const more = { ...hours, [hoursSettings(short)]: line }; if (hasRoom({ ...all, ...more })) hours = more }
  return { ...all, ...Object.fromEntries(Object.entries(hours).sort()) }
}
async function saveVariables(s: PhoneState, o?: Options) {
  const all = variables(s, o)
  changeState(now => { now.sent = JSON.stringify(Object.fromEntries(Object.entries(sentTo(now)).filter(([k, v]) => all[k] === v))) })
  await setVariables(s, s.serviceSid!, s.environmentSid!, all, SOMETIMES)
  changeState(now => { now.sent = JSON.stringify(all) })
}
const isStale = (s: PhoneState) => (s.sent ? s.sent !== JSON.stringify(variables(s)) : Object.keys(keptHours()).length > 0)
/** Twilio keeps 450 bytes for each, and about 3 KB for all of them together. */
const hasRoom = (all: Record<string, string>) => Buffer.byteLength(JSON.stringify(all)) <= 2_600
function assertRoom(all: Record<string, string>, number?: string) {
  if (number && Buffer.byteLength(all[ownSettings(number)] ?? '') > 450) throw new AppError('That is too long for Twilio, all that callers hear on this number together. Make it a bit shorter.')
  if (!hasRoom(all)) throw new AppError('Twilio has no room for that many different greetings. Make some shorter, or use the one for all numbers.')
}
/** After a greeting was recorded or taken away, or a number got another person. */
export const greetingsChanged = async () => { const s = await ensureVoice(); assertRoom(variables(s)); await saveVariables(s) }

const SCRIPTS = [['/voice', VOICE_FUNCTION], ['/message', MESSAGE_FUNCTION]].map(([path, data]) => ({ kind: 'Functions' as const, path, visibility: 'protected' as const, mime: 'application/javascript', data }))
/** Something is switched on that only the newest script knows. */
const needsNew = () => Object.keys(greetings()).length > 0 || firstPerson().ringPhone || ringsOthers() || getState()!.lines.some(l => Object.values(recordingOf(l)).some(v => v !== undefined))
/** What answers calls at Twilio. Made with the first number, brought up to date when an older CRM made it, and made again when somebody deleted it. `newest`: whoever asks cannot do with an older one. */
async function ensureVoice(newest = needsNew()): Promise<PhoneState> {
  let s = getState()!
  const there = !!(s.serviceSid && s.environmentSid && s.domain && s.appSid) && await twilio(s, 'GET', `https://serverless.twilio.com/v1/Services/${s.serviceSid}`).then(() => true, err => { if (err instanceof TwilioError && err.twilioStatus === 404) return false; throw err })
  if (there) {
    // The one with who rings is the third. Without a team nothing changes over there until it is needed.
    if (s.script === SCRIPT || ((s.script ?? 0) >= 2 && noTeam() && !newest)) return s
    await replaceFunctions(s, SCRIPTS)
    s = changeState(now => { now.script = SCRIPT })
    // They work as before, so one that does not take it now gets it with its next change.
    for (const line of readyLines(s).filter(l => !l.goneAt && !l.elsewhere)) await pointHere(s, line).catch(err => console.error('[phone script]', message(err)))
    return getState()!
  }
  await removeVoice(s)
  s = changeState(now => { now.identity ??= `crm_${randomBytes(6).toString('hex')}` })
  const all = variables(s), { environmentSid, domain } = await hostFiles(s, 'crm-voice', SCRIPTS, all, serviceSid => { changeState(now => { now.serviceSid = serviceSid }) })
  s = changeState(now => { Object.assign(now, { environmentSid, domain, script: SCRIPT, sent: JSON.stringify(all) }) })
  const { sid: appSid } = await twilio(s, 'POST', `${account(s)}/Applications.json`, { FriendlyName: 'Homou on my computer', VoiceUrl: voiceUrl(s), VoiceMethod: 'POST' })
  s = changeState(now => { now.appSid = appSid })
  // Numbers that pointed at the old one.
  for (const line of readyLines(s)) if (!line.goneAt) await pointHere(s, line)
  return s
}
/** For what only the newest script knows. When an older one is there, it is brought up to date meanwhile, and calls go on as before. */
export function newestVoice(): PhoneState {
  const s = readyState()
  if (!s) throw notConnected('phone')
  if (s.script === SCRIPT) return s
  if (!busy) void alone(() => ensureVoice(true)).catch(err => console.error('[phone script]', message(err)))
  throw new AppError('Your phone line is getting ready for this. Try again in a minute.', { status: 409, code: 'busy' })
}
async function removeVoice(s: PhoneState) {
  if (s.appSid) await remove(s, `${account(s)}/Applications/${s.appSid}.json`)
  if (s.serviceSid) await removeService(s, s.serviceSid)
  if (s.appSid || s.serviceSid) changeState(now => { delete now.appSid; delete now.serviceSid; delete now.environmentSid; delete now.domain; delete now.script })
}
/** Answers with Twilio's own clock, because the times of texts and calls are compared with it. */
async function pointHere(s: PhoneState, { sid, number, original }: Pick<Line, 'sid' | 'number' | 'original'>): Promise<number> {
  const ring = ringPlan(number).address ?? undefined, url = voiceUrl(s) + (ring ? `?ring=${ring}` : ''), otherwise = messageUrl(s)
  changeLine(sid, { safe: false })
  await twilio(s, 'POST', numberUrl(s, sid), {
    VoiceUrl: url, VoiceMethod: 'POST', ...(otherwise && { VoiceFallbackUrl: otherwise, VoiceFallbackMethod: 'POST' }),
    // Either of these would win over the address above.
    VoiceApplicationSid: original.voice_application_sid ? '' : undefined, TrunkSid: original.trunk_sid ? '' : undefined,
    // Texting settings stay as they are, except Twilio's demo, which would auto-reply to customers.
    SmsUrl: isDemo(original.sms_url) ? '' : undefined,
  })
  const now = await twilio(s, 'GET', numberUrl(s, sid))
  if (now.voice_url !== url || now.voice_application_sid || now.trunk_sid) throw new AppError('The number did not accept the new settings.', { status: 502 })
  changeLine(sid, { ring, safe: !!otherwise })
  return Date.parse(now.date_updated) || Date.now()
}

/** Takes a number into use. Everything it changed is put back when a step fails. */
export async function setUp(original: Json) {
  const { sid, phone_number: number } = original
  if (!can(original, 'voice')) throw new AppError('That number cannot make calls. Pick another one.')
  const known = getState()!.lines.find(l => l.number === number)
  if (known?.readyAt) throw new AppError(`${formatPhone(number)} is already in your CRM`, { status: 409, code: 'already_here' })
  // Left over from a setup that stopped halfway.
  if (known) await letGo(known)
  // Every number starts without recording, also when the old switch for all of them was on.
  changeState(s => { s.lines.push({ sid, number, original, ...(oldRecord() && { record: false }) }) })
  try {
    const s = await ensureVoice()
    if (oldRecord()) await saveVariables(s)
    const readyAt = await pointHere(s, { sid, number, original })
    changeState(now => { now.lines = now.lines.map(l => (l.sid === sid ? { ...l, readyAt } : l)); if (!now.lines.some(l => l.sid === now.defaultSid && l.readyAt)) now.defaultSid = sid })
    setProblem(null)
  } catch (err) {
    // If this fails too, the background sync keeps trying until the number is back the way it was.
    await letGo(lineOf(sid)).catch(() => setProblem(UNDO_PENDING))
    throw err
  }
  await checkTexting(getState()!).catch(() => {})
}
const UNDO_PENDING = 'Setup did not finish, and your number is not back to its old settings yet. The CRM keeps trying.'

/** Puts a number back exactly as it was and forgets it. What the CRM made at Twilio goes with the last one. Never gives up the number itself. */
async function letGo(line: Line) {
  const s = getState()!, o = line.original
  if (s.domain) {
    const now = await twilio(s, 'GET', numberUrl(s, line.sid)).catch(err => { if (err instanceof TwilioError && err.twilioStatus === 404) return null; throw err })
    // Pointed somewhere else since, or never pointed here: leave it alone.
    const theirs = now && comesHere(s, now.voice_url) ? await othersIn(s, [o]) : []
    if (now && comesHere(s, now.voice_url)) await twilio(s, 'POST', numberUrl(s, line.sid), {
      VoiceUrl: isOurs(o.voice_url, theirs) ? '' : o.voice_url ?? '', VoiceMethod: o.voice_method ?? 'POST',
      // Twilio takes a second address only next to a first one.
      ...(isOurs(now.voice_fallback_url) && { VoiceFallbackUrl: isOurs(o.voice_url, theirs) || !o.voice_url ? '' : o.voice_fallback_url ?? '', VoiceFallbackMethod: o.voice_fallback_method ?? 'POST' }),
      VoiceApplicationSid: o.voice_application_sid || undefined, TrunkSid: o.trunk_sid || undefined,
      SmsUrl: isDemo(o.sms_url) && !now.sms_url ? o.sms_url : undefined,
    })
  }
  await forgetLine(line.sid)
}
/** The next one that can text takes over as the default. */
export const nextDefault = (sid: string) => { const left = readyLines().filter(l => l.sid !== sid && !l.goneAt); return left.find(l => can(l.original, 'sms')) ?? left[0] ?? null }
export async function forgetLine(sid: string) {
  const next = nextDefault(sid), number = getState()!.lines.find(l => l.sid === sid)?.number
  // Without any number left, the script goes too. Only then is the last one forgotten, so a failure here is tried again.
  if (getState()!.lines.length === 1) { await removeVoice(getState()!); await dropWriter(getState()!); forgetWriting() }
  const s = changeState(now => { now.lines = now.lines.filter(l => l.sid !== sid); if (now.defaultSid === sid) now.defaultSid = next?.sid })
  const texting = { ...textingOf() }
  if (delete texting[sid]) setSetting('phone_texting', texting)
  if (number) forgetNumber(number)
  const { [number ?? '']: spoken, ...others } = greetings()
  if (spoken) { setSetting('phone_greetings', others); await removeService(s, spoken.sid).catch(() => {}) }
  if (s.lines.length && s.domain && s.identity) await saveVariables(s).catch(err => console.error('[phone settings]', message(err)))
}
/** Finishes an undo that a crash or a lost connection interrupted. */
export async function finishUndo() {
  const s = getState()
  if (busy || !s || (!s.lines.some(l => !l.readyAt) && (s.lines.length || !(s.serviceSid || s.appSid)))) return
  await alone(async () => {
    for (const line of s.lines) if (!line.readyAt) await letGo(line)
    if (!getState()!.lines.length) await removeVoice(getState()!)
    setProblem(null)
  })
}

const cannotRestore = (err: unknown) => new AppError(`Your number could not be put back to its old settings. ${err instanceof TwilioError && err.twilioStatus === 401 ? 'Twilio no longer accepts the saved key.' : message(err)}`, { status: 502, code: 'cannot_restore' })
/** Stops using a number here. It stays on the account, set up as it was before. */
export const leaveNumber = (sid: string) => alone(async () => {
  try { await letGo(lineOf(sid)) } catch (err) { throw cannotRestore(err) }
})
/** Its calls ring here again, after somebody changed that at Twilio. */
export const repairNumber = (sid: string) => alone(async () => {
  const line = lineOf(sid)
  await pointHere(await ensureVoice(), line)
  changeLine(sid, { elsewhere: undefined })
})
export type LinePatch = { label?: string | null; greeting?: string | null; toVoicemail?: boolean; isDefault?: true; memberId?: string | null; ring?: Ring | null; record?: boolean; notice?: string; transcripts?: boolean }
/** Twilio has nothing to do with the name, so that waits for nothing. */
export async function saveLine(sid: string, { label, ...patch }: LinePatch) {
  lineOf(sid)
  if (label !== undefined) { changeLine(sid, { label: label?.trim() || undefined }); changed('connections') }
  if (Object.keys(patch).length) await saveCalls(sid, patch)
}
const saveCalls = (sid: string, patch: Omit<LinePatch, 'label'>) => alone(async () => {
  if (patch.memberId !== undefined || patch.ring !== undefined) await saveWhose(lineOf(sid), patch)
  const before = lineOf(sid), after: Pick<Line, 'greeting' | 'greetingOf' | 'toVoicemail' | 'record' | 'notice' | 'transcripts'> = { greeting: before.greeting, greetingOf: before.greetingOf, toVoicemail: before.toVoicemail, record: before.record, notice: before.notice, transcripts: before.transcripts }
  if (patch.greeting !== undefined) Object.assign(after, { greeting: patch.greeting?.trim() || undefined, greetingOf: holderOf(before.number) })
  if (patch.toVoicemail !== undefined) after.toVoicemail = patch.toVoicemail || undefined
  if (patch.record !== undefined) after.record = patch.record
  if (patch.notice !== undefined) after.notice = after.record && patch.notice === NOTICE ? undefined : patch.notice
  if (patch.transcripts !== undefined) after.transcripts = patch.transcripts || undefined
  if (!isRecorded(after)) {
    if (patch.transcripts) throw new AppError('Only recorded calls can be written down. Switch on recording first.')
    after.transcripts = undefined
  }
  if (patch.isDefault && before.goneAt) throw new AppError(`${choiceOf(before).problem}, so it cannot be your default`)
  const edited = () => { const s = getState()!; return { ...s, lines: s.lines.map(l => (l.sid === sid ? { ...l, ...after } : l)), defaultSid: patch.isDefault ? sid : s.defaultSid } }
  // Twilio first, so the screen never shows a greeting that callers do not hear.
  const recording = patch.record !== undefined || patch.notice !== undefined
  if (patch.greeting !== undefined || patch.toVoicemail !== undefined || recording) {
    const all = variables(edited())
    assertRoom(all, before.number)
    await (recording ? ensureVoice(true) : ensureVoice())
    await saveVariables(edited())
  }
  if (patch.transcripts) await writerFor(readyState()!)
  saveState(edited())
  // Each call says which number it goes out from, so this one is only a fallback.
  if (patch.isDefault) await saveVariables(edited()).catch(err => console.error('[phone settings]', message(err)))
})

/** Whose a number is, who rings and what callers hear. Taken back when Twilio does not take it, so the screen never shows somebody whose phone stays silent. */
async function saveWhose(line: Line, { memberId, ring }: LinePatch) {
  const told = JSON.stringify(variables(getState()!)), was = setWhose(line.number, { memberId, ring }), now = holderOf(line.number), one = noTeam()
  if (one) moveGreetings(line, was.memberId ?? undefined, now)
  try {
    if (JSON.stringify(variables(getState()!)) !== told) await saveVariables(await ensureVoice())
    if (isLate(line)) await pointHere(await ensureVoice(), line)
  } catch (err) { setWhose(line.number, was); if (one) moveGreetings(line, now, was.memberId ?? undefined); throw err }
  if (isStale(getState()!)) await saveVariables(getState()!).catch(err => console.error('[phone settings]', message(err)))
}
function moveGreetings({ sid, number }: Line, from: string | undefined, to: string | undefined) {
  if (from === to) return
  if (lineOf(sid).greetingOf === from) changeLine(sid, { greetingOf: to })
  const all = greetings()
  if (all[number]?.of === from && all[number]) setSetting('phone_greetings', { ...all, [number]: { ...all[number], of: to } })
}
/** Rings somebody else than Twilio knows, or does not have the second address yet. */
const isLate = (l: Line) => !!l.readyAt && !l.goneAt && !l.elsewhere && ((ringPlan(l.number).address ?? undefined) !== l.ring || (!l.safe && getState()!.script === SCRIPT))
/** Whether somebody else may call and take calls, which only the newest script knows about. */
const others = () => team().some(p => p.id !== FIRST_ID && p.status === 'active' && mayDo(p, 'calls'))
/** Tells Twilio who rings now, for the numbers where that changed: somebody joined, is away, or their day is over. While nothing did it asks nothing. */
export async function sendRingPlans() {
  const s = readyState()
  if (!s || busy || !(readyLines(s).some(isLate) || isStale(s) || (s.script !== SCRIPT && (needsNew() || (!noTeam() && others()))))) return
  await alone(async () => {
    const now = await ensureVoice(), save = async () => { if (isStale(getState()!)) await saveVariables(getState()!) }
    await save().catch(() => {})
    // One that fails does not hold up the others, and is tried again.
    for (const l of readyLines(now).filter(isLate)) await pointHere(now, l).catch(err => console.error('[who rings]', message(err)))
    await save()
  })
}

/** `force` forgets the account even when the numbers cannot be put back, for a key that was deleted at Twilio. */
export const disconnect = (force: boolean) => alone(async () => {
  const s = getState()
  if (!s) return
  if (!force) {
    for (const p of [...hostedPictures(), ...Object.values(greetings())]) await removeService(s, p.sid).catch(() => {})
    try {
      for (const line of s.lines) await letGo(line)
      await removeVoice(getState()!)
    } catch (err) { throw cannotRestore(err) }
  }
  for (const l of getState()?.lines ?? []) forgetNumber(l.number)
  for (const key of ['phone', 'phone_pictures', 'phone_sync', 'phone_texting', 'phone_greetings']) removeSetting(key)
  forgetWriting()
  Object.assign(health, { problem: null, lastSyncAt: null, needsKey: false })
})
export const hostedPictures = () => getSetting<{ sid: string; at: number }[]>('phone_pictures') ?? []

export const saveOptions = (patch: Partial<Options>) => alone(async () => {
  const next = { ...getOptions(), ...patch }
  const s = readyState()
  if (s) await saveVariables(s, next)
  setSetting('phone_settings', next)
})

// ---- Is every number still there? ----
/** Notices what was changed at Twilio. Answers with the numbers that went missing since the last look. */
export async function checkNumbers(s: PhoneState): Promise<string[]> {
  const owned = await listOwned(s), lost: string[] = [], theirs = await othersIn(s, owned).catch(() => [])
  for (const line of readyLines(s)) {
    // Bought back, it is the same number under another id.
    const row = owned.find(n => n.sid === line.sid) ?? owned.find(n => n.phone_number === line.number)
    if (!row && !line.goneAt) lost.push(line.number)
    const next: Partial<Line> = row
      ? { sid: row.sid, goneAt: undefined, elsewhere: comesHere(s, row.voice_url) ? undefined : usedBy(row, theirs) ?? 'nothing', ring: comesHere(s, row.voice_url) ? ringIn(row.voice_url) : line.ring, original: { ...line.original, capabilities: row.capabilities ?? line.original.capabilities } }
      : { goneAt: line.goneAt ?? Date.now() }
    if (JSON.stringify({ ...line, ...next }) === JSON.stringify(line)) continue
    changeLine(line.sid, next)
    if (row && row.sid !== line.sid && s.defaultSid === line.sid) changeState(now => { now.defaultSid = row.sid })
  }
  return lost
}

// ---- US texting registration ----
const TOLL_FREE = /^\+18(00|33|44|55|66|77|88)/
type Texting = Record<string, PhoneTexting>
/** By the id of the number. One number's answer from before there were several is simply asked again. */
const textingOf = (): Texting => { const saved = getSetting<Texting>('phone_texting'); return !saved || 'ready' in saved ? {} : saved }
const NOT_CHECKED: PhoneTexting = { state: 'missing', message: 'Not checked yet. Press Check now.', link: null }
async function readTexting(s: PhoneState): Promise<Texting> {
  const out: Texting = {}, open: Line[] = []
  for (const l of readyLines(s)) {
    if (!can(l.original, 'sms')) out[l.sid] = { state: 'cannot', message: 'This number cannot send texts. Calls work.', link: null }
    else if (!l.number.startsWith('+1')) out[l.sid] = { state: 'not_needed', message: 'Numbers from this country need no registration.', link: null }
    else if (TOLL_FREE.test(l.number)) {
      const { verifications = [] } = await twilio(s, 'GET', `https://messaging.twilio.com/v1/Tollfree/Verifications?TollfreePhoneNumberSid=${l.sid}`)
      const status = (verifications as Json[]).map(v => v.status), why = (verifications as Json[]).find(v => v.status === 'TWILIO_REJECTED')?.rejection_reason
      out[l.sid] = status.includes('TWILIO_APPROVED') ? { state: 'registered', message: 'This number is verified for texting.', link: null }
        : status.some(v => v === 'PENDING_REVIEW' || v === 'IN_REVIEW') ? { state: 'waiting', message: 'Twilio is reviewing this number for texting. This takes a few days.', link: CONSOLE }
          : status.includes('TWILIO_REJECTED') ? { state: 'refused', message: `Twilio turned this number down for texting.${why ? ` ${why}` : ''} Fix it in Twilio and send it again.`, link: CONSOLE }
            : { state: 'missing', message: 'Toll-free numbers need to be verified before carriers let their texts through.', link: CONSOLE }
    } else open.push(l)
  }
  if (!open.length) return out
  for (const l of open) out[l.sid] = { state: 'missing', message: 'US carriers block texts from numbers that are not registered. Register yours in Twilio.', link: `${REGISTER}brands` }
  const { services = [] } = await twilio(s, 'GET', 'https://messaging.twilio.com/v1/Services?PageSize=100')
  for (const service of services as Json[]) {
    const base = `https://messaging.twilio.com/v1/Services/${service.sid}`
    const numbers = await numbersIn(s, service.sid)
    const mine = open.filter(l => numbers.includes(l.sid) && out[l.sid].state !== 'registered')
    if (!mine.length) continue
    const { compliance = [] } = await twilio(s, 'GET', `${base}/Compliance/Usa2p`)
    const status = (compliance as Json[]).map(c => c.campaign_status), why = (compliance as Json[]).flatMap(c => c.errors ?? []).map(e => e.description).filter(Boolean).join(' ')
    const next: PhoneTexting | null = status.includes('VERIFIED') ? { state: 'registered', message: 'Registered. US carriers accept its texts.', link: null }
      : status.some(v => v === 'PENDING' || v === 'IN_PROGRESS') ? { state: 'waiting', message: 'The registration is being reviewed. This usually takes up to a week.', link: `${REGISTER}campaigns` }
        : status.some(v => v === 'FAILED' || v === 'SUSPENDED') ? { state: 'refused', message: `The registration was turned down.${why ? ` ${why}` : ' Open it in Twilio to see why.'} Fix it and send it again.`, link: `${REGISTER}campaigns` } : null
    if (next) for (const l of mine) out[l.sid] = next
  }
  return out
}
export async function checkTexting(s: PhoneState) {
  const next = await readTexting(s)
  if (JSON.stringify(next) !== JSON.stringify(getSetting('phone_texting'))) setSetting('phone_texting', next)
}
/** Nothing left that could still change by itself. */
export const textingSettled = (s: PhoneState) => readyLines(s).every(l => ['registered', 'not_needed', 'cannot'].includes(textingOf()[l.sid]?.state))

// ---- What the screens show ----
export function choiceOf(l: Line): PhoneChoice {
  const { memberId } = whoseNumber(l.number)
  return { number: l.number, label: l.label ?? null, sms: can(l.original, 'sms'), voice: can(l.original, 'voice'), problem: l.goneAt ? `${formatPhone(l.number)} is not on your Twilio account any more` : null, ...(memberId && { memberId }), ...(isRecorded(l) && { recorded: true as const }) }
}
/** The default first, then in the order they came. */
export const inOrder = (s: PhoneState | null = getState()) => { const first = defaultLine(s); return first ? [first, ...readyLines(s).filter(l => l !== first)] : [] }
export async function phoneStatus(): Promise<PhoneStatus> {
  const s = getState(), ready = readyState() != null, texting = textingOf()
  let numbers: PhoneOwned[] = [], { problem } = health
  if (s && !ready && !busy) {
    try { numbers = await ownedNumbers() } catch (err) { problem ??= message(err) }
  }
  const first = defaultLine(s)
  return {
    connected: ready, accountName: s?.accountName ?? null, number: first?.number ?? null, numbers,
    lines: await Promise.all(inOrder(s).map(async l => ({
      ...choiceOf(l), ...whoseNumber(l.number), sid: l.sid, isDefault: l.sid === first!.sid, texting: textingNow(l, texting[l.sid] ?? NOT_CHECKED), monthly: await monthlyPrice(s!, l), usedBy: usesOf(l.number),
      greeting: ownWritten(l) ?? null, toVoicemail: !!l.toVoicemail, record: isRecorded(l), notice: noticeOf(l), transcripts: !!l.transcripts, gone: !!l.goneAt, elsewhere: l.elsewhere ?? null,
    }))),
    voicemailGreeting: getOptions().voicemailGreeting, ringSeconds: getOptions().ringSeconds, spoken: Object.fromEntries(Object.entries(greetings()).filter(([k]) => !k.startsWith('+') || ownSpoken(k, greetings())).map(([k, { fileId, seconds }]) => [k, { fileId, seconds }])), lastSyncAt: health.lastSyncAt, problem, needsKey: health.needsKey,
  }
}
