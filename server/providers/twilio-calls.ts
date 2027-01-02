import { and, desc, eq, gte, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm'
import { FIRST_ID } from '../../shared/team.ts'
import type { CallProviderName, Dialed, Resulted } from '../../shared/calls.ts'
import type { Call, ContactView } from '../../shared/types.ts'
import type { RecentCall } from '../../shared/views.ts'
import { calls, contacts, db, numbers, seesAll, withDeleted } from '../db/index.ts'
import { asCrm, currentActor } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { normalizePhone } from '../lib/phone.ts'
import { contactsById, everybodyAt, findByAddress, getContact } from '../services/contacts.ts'
import { holdLine, mayCall, practiceCall, wrongNumbers, wrongNumberText } from '../services/call-list.ts'
import { picked, setResult } from '../services/call-results.ts'
import { assertCanContact, saveCall } from '../services/messages.ts'
import { adder, assign } from '../services/assign.ts'
import { alone, newContacts, personForNew, whoseContact } from '../services/members.ts'
import { byHand, numberFor, personOf, ringsFirst } from '../services/phone-numbers.ts'
import { foundIn } from '../services/search.ts'
import { noteOnContact } from '../services/tasks.ts'
import { comeBack } from '../services/trash.ts'
import { callProvider } from './call-provider.ts'
import { findProfile } from './twilio-a2p.ts'
import { defaultLine, readyState } from './twilio-api.ts'
import { handoverOf, pickedUp } from './twilio-handover.ts'
import { getOptions } from './twilio-setup.ts'
import { contactFor } from './twilio-sync.ts'
import { writeAgain, writings } from './twilio-transcripts.ts'

const EMERGENCY = new Set(['911', '1911', '933', '988', '112', '999', '000'])

// ---- Somebody the caller does not see ----
const nameFor = (c: ContactView) => (seesAll([c.id]) ? c.name : whoseContact(c.assignedId))
/** The call itself is theirs, so they can write down how it went. Whom it was with stays out of the answer. */
const told = <T extends Call>(call: T): T => (seesAll([call.contactId]) ? call : { ...call, contactId: null, messageId: null, recordingFileId: null, transcript: null, summary: null })

type Dial = { phone: string; contactId?: string | null; from?: string; provider?: CallProviderName | null; /** The call task this is for, when a list is gone through. */ taskId?: string; /** They were called today already, and you want to again. */ again?: boolean; /** The window that calls. */ tab?: string }
/** Everything that has to be right before a phone rings. `connected` false means the CRM has no line of its own yet, `practice` that nobody is called. `from`: the number it goes out from. */
export function prepareCall({ taskId, again, tab, ...input }: Dial): Dialed {
  if (taskId) input = { ...input, ...mayCall(taskId, again) }
  if (EMERGENCY.has(input.phone.replace(/\D/g, ''))) throw new AppError('The CRM cannot call emergency numbers. Pick up a normal phone and call from there.', { code: 'emergency' })
  const phone = normalizePhone(input.phone)
  if (!phone) throw new AppError(input.phone.trim() ? `"${input.phone.trim()}" is not a full phone number` : 'Enter a phone number')
  const contact = input.contactId ? getContact(input.contactId) : findByAddress({ phone })
  const provider = callProvider(input.from ? 'twilio' : input.provider), connected = !!provider, practice = practiceCall(contact, provider)
  if (contact?.sample && !practice) throw new AppError(`${nameFor(contact)} is a sample person with a made-up number, so there is nobody to call`, { code: 'sample' })
  // Somebody who was deleted and asked for no calls still gets none. Without that they are back as soon as you call them.
  for (const person of [contact, ...everybodyAt({ phone })]) if (person) assertCanContact({ ...person, name: nameFor(person) }, 'call')
  if (contact && wrongNumbers(contact.id).has(`${contact.id} ${phone}`)) throw new AppError(wrongNumberText(phone, nameFor(contact)), { status: 409, code: 'wrong_number' })
  if (provider && !provider.reaches(phone)) throw new AppError('Your CRM line can only call US and Canada numbers. Use your own phone for this one.')
  if (tab && (connected || practice)) holdLine(tab)
  const seen = contact && seesAll([contact.id])
  return { phone, contactId: seen ? contact.id : null, name: seen ? contact.name : null, ...(contact && !seen && { of: contact.assignedId }), connected, practice, provider: provider?.name ?? null, from: provider?.name === 'twilio' ? numberFor(contact?.id ?? null, 'voice', input.from ? [input.from] : undefined, byHand()) : null }
}

/** Twilio calls US and Canadian phones only for accounts it has verified. The browser just sees such a call end, so this is asked afterwards. Null: that is not why. */
export async function whyBlocked(): Promise<string | null> {
  const s = readyState(), status = s && (await findProfile(s))?.status
  if (!s || status === 'twilio-approved') return null
  return `Twilio did not put the call through. It only calls US and Canadian phones once it has verified who you are. ${status === 'pending-review' || status === 'in-review' ? 'It is checking that now, which takes up to three days.' : status === 'twilio-rejected' ? 'It needs a correction from you first. Settings, Phone numbers shows which.' : 'That is free. Settings, Phone numbers shows how.'}`
}

const FINISHED: Call['status'][] = ['completed', 'missed', 'voicemail', 'failed', 'busy', 'no_answer', 'canceled']
/** With a `sid` it is a call running in the browser, and the sync fills in how it ended. Without one it is a call made on another phone, or with `practice` one that nobody got. `line`: which of your numbers it is on. */
type Logged = { phone: string; contactId?: string | null; direction: 'in' | 'out'; sid?: string; line?: string | null; answered?: boolean; outcome?: string; notes?: string; practice?: boolean; taskId?: string; at?: number }
export const logCall = (input: Logged): Call | Resulted => told(keepLogged(input))
function keepLogged(input: Logged): Call | Resulted {
  const { by } = currentActor(), incoming = input.direction === 'in'
  const known = input.sid ? withDeleted(() => db.select().from(calls).where(eq(calls.providerSid, input.sid!)).get()) : undefined
  if (known && FINISHED.includes(known.status)) return known
  // It was handed to them, or came back. It is the same call, whichever way it began.
  const handed = known && handoverOf(input.sid!) && (input.answered ? pickedUp(input.sid!, by ?? FIRST_ID) : known)
  if (handed) return handed
  const why = input.direction === 'out' ? 'You called them' : 'They called you', contact = input.contactId ? comeBack(input.contactId, why) : contactFor(input.phone, 'Call', why, () => (incoming ? personForNew(personOf(input.line)) : adder()))
  const line = input.line === null ? null : input.line || (defaultLine()?.number ?? null), other = normalizePhone(input.phone) ?? input.phone
  const call = saveCall({
    contactId: contact.id, direction: input.direction, providerSid: input.sid, simulated: input.practice,
    status: input.sid ? (input.answered ? 'in_progress' : 'ringing') : input.practice && !input.outcome ? (input.answered ? 'completed' : 'no_answer') : picked(input.outcome),
    // It rings for several, and it is of whoever picks up.
    ...((!incoming || input.answered || !input.sid) && by && { memberId: by }),
    fromNumber: input.direction === 'in' ? other : input.sid ? line : null, toNumber: input.direction === 'in' ? line : other,
  })
  // Picking up is an answer by hand, and new contacts can go to whoever gives the first one.
  if (incoming && input.answered && by && !contact.assignedId && newContacts().to.kind === 'first') assign({ what: 'contacts', ids: [contact.id], to: { kind: 'member', id: by } })
  const noted = input.notes ? changeCall(call.id, { notes: input.notes, onContact: true }) : call
  return input.outcome ? setResult(call.id, input.outcome, input) : noted
}

/** `onContact` also keeps the notes in the contact's notes, updating the same one while they are still being written. `outcome` is the id of a result, `taskId` and `at` go with it. What you write and say is kept with them also when they were deleted during the call. */
export const updateCall = (id: string, patch: Patch): Call | Resulted => told(changeCall(id, patch))
type Patch = { outcome?: string | null; taskId?: string; at?: number; notes?: string; onContact?: boolean }
const changeCall = (id: string, patch: Patch): Call | Resulted => withDeleted(() => {
  const call = db.select().from(calls).where(eq(calls.id, id)).get()
  if (!call) throw notFound('Call')
  const { onContact, outcome, taskId, at, notes: text } = patch
  if (onContact && text?.trim()) noteOnContact(call, text)
  const saved = text === undefined ? call : saveCall({ id, contactId: call.contactId, direction: call.direction, notes: text })
  return outcome === undefined ? saved : setResult(id, outcome, { taskId, at })
})

/** The words around what was searched for, so that one sees why a call is there. */
function saidWith(transcript: string | null, words: string): { found?: string } {
  const text = (transcript ?? '').replace(/^\[[\d:]+\] \w+: /gm, '').replace(/\s+/g, ' '), at = text.toLowerCase().indexOf(words.split(/\s+/)[0])
  return at < 0 ? {} : { found: `${at > 30 ? '…' : ''}${text.slice(at > 30 ? at - 25 : 0, at + 80).trim()}` }
}
type LogQuery = { contactId?: string; since?: number; /** The calls of one teammate. */ who?: string; number?: string; missed?: boolean; /** A name, a number, or words that were said or noted. */ search?: string; limit?: number; /** Only what is older than this call. */ before?: string }
/** `since`: every call you made from then on, for counting what came out of it. `who`: the ones somebody made or took, and the ones missed on their number or from their contacts. */
export function recentCalls({ contactId, since, who, number, missed, search, limit = 30, before }: LogQuery = {}): RecentCall[] {
  const { by } = currentActor(), team = !!by && !alone(), nobodys = isNull(calls.memberId), one = since ? by : who
  // Those from before there was a team are the first person's.
  const made = one === FIRST_ID ? or(eq(calls.memberId, one), and(nobodys, sql`coalesce(${calls.toNumber}, '') not in (select ${numbers.number} from ${numbers} where ${numbers.memberId} <> ${FIRST_ID})`)) : eq(calls.memberId, one ?? '')
  const whose = !team || !one ? undefined : since ? made : or(made, and(nobodys, or(eq(contacts.assignedId, one), inArray(calls.toNumber, db.select({ n: numbers.number }).from(numbers).where(eq(numbers.memberId, one))))))
  const words = search?.trim().toLowerCase(), digits = words && /^[\d\s()+.-]+$/.test(words) ? words.replace(/\D/g, '') : ''
  // What was said and noted is found only with whom one sees. The number is on the call itself.
  const found = !words ? undefined : or(and(isNotNull(contacts.id), foundIn(sql`${contacts.firstName} || ' ' || ${contacts.lastName} || ' ' || coalesce(${contacts.email}, '') || ' ' || coalesce(${calls.transcript}, '') || ' ' || coalesce(${calls.notes}, '')`, words)), digits.length >= 3 ? sql`instr(iif(${calls.direction} = 'in', ${calls.fromNumber}, ${calls.toNumber}), ${digits})` : undefined)
  // A call of yours with somebody you do not see is still a call of yours.
  const rows = db.select().from(calls).leftJoin(contacts, eq(contacts.id, calls.contactId)).where(and(
    contactId ? eq(calls.contactId, contactId) : undefined, since ? and(gte(calls.startedAt, since), eq(calls.direction, 'out')) : undefined, whose, found,
    number ? sql`${number} in (${calls.fromNumber}, ${calls.toNumber})` : undefined, missed ? and(eq(calls.direction, 'in'), notInArray(calls.status, ['ringing', 'in_progress', 'completed'])) : undefined,
    // Several can begin in the same second.
    before ? sql`(${calls.startedAt}, ${calls.id}) < (select b.started_at, b.id from calls b where b.id = ${before})` : undefined,
  )).orderBy(desc(calls.startedAt), desc(calls.id)).limit(since ? 5_000 : limit).all()
  const people = contactsById(rows.flatMap(r => r.contacts?.id ?? [])), others = asCrm(() => contactsById(rows.filter(r => !r.contacts).map(r => r.calls.contactId))), writing = writings()
  return rows.flatMap(({ calls: c, contacts: p }): RecentCall[] => {
    const other = others.get(c.contactId)
    if (!p && !other) return []
    return [{
      id: c.id, contactId: p?.id ?? '', name: p ? people.get(p.id)!.name : '', phone: (c.direction === 'in' ? c.fromNumber : c.toNumber) ?? p?.phone ?? '', line: c.direction === 'in' ? c.toNumber : c.fromNumber, direction: c.direction, status: c.status, startedAt: c.startedAt, durationSec: c.durationSec, outcome: c.outcome, notes: c.notes,
      ...(team && { memberId: c.memberId }), ...(other && { of: other.assignedId }),
      ...(p && { ...(words && saidWith(c.transcript, words)), ...(c.recordingFileId != null && { recordingFileId: c.recordingFileId }), ...(c.transcript && { written: true as const }), ...(writing[c.id] && { writing: writing[c.id] }) }),
    }]
  })
}
/** What was said on a call. Only for whoever sees whom it was with. */
function heard(id: string): Call {
  const call = db.select().from(calls).where(eq(calls.id, id)).get()
  if (!call || !seesAll([call.contactId])) throw notFound('Call')
  return call
}
export const callOf = (id: string) => ({ ...heard(id), writing: writings()[id] })
export const writeCallAgain = (id: string) => writeAgain(heard(id).id)
/** `of`: whose contact it is. Without an id and a name it is somebody you do not see. `first` false: that teammate is asked first, and it rings here a few seconds later. */
export function whoIsCalling(phone: string, line?: string) {
  const contact = asCrm(() => findByAddress({ phone })), { by } = currentActor()
  if (!contact) return null
  const seen = seesAll([contact.id])
  return { contactId: seen ? contact.id : null, name: seen ? contact.name : null, companyName: seen ? contact.companyName : null, ...(by && !alone() && { of: contact.assignedId, first: ringsFirst(line, contact.assignedId, by, getOptions().ringSeconds) }) }
}
export function recordingOf(callId: string) {
  const call = db.select().from(calls).where(eq(calls.id, callId)).get()
  if (!call) throw notFound('Call')
  if (call.recordingFileId === '') throw notFound('Recording')
  if (!call.recordingFileId) throw new AppError('The recording is not ready yet. Try again in a minute.', { status: 404, code: 'not_ready' })
  return call.recordingFileId
}
