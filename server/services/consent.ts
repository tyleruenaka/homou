import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm'
import { plainConsent, type Agreed, type AiCallConsent, type AiCallConsentRecord, type Consent, type ConsentRecord } from '../../shared/widget.ts'
import { activities, contacts, db, messages } from '../db/index.ts'
import { changed, currentActor, emit, runAs } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { readyState } from '../providers/twilio-api.ts'
import { logActivity } from './activity.ts'
import { wrongNumbers, wrongNumberText } from './call-list.ts'
import { getContact } from './contacts.ts'
import { acting } from './members.ts'

/** Whether people agreed to get texts. Every time they were asked is a line in their timeline that is never changed. START and STOP are read from the texts themselves. */

const TYPE = 'text_consent'
const STOP = ['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'revoke', 'optout', 'opt out', 'opt-out'], START = ['start', 'unstop']
const WORD = sql<string>`lower(trim(${messages.body}, ' .!' || char(9, 10, 13)))`
const fromThem = (contactId: string, phone: string) => and(eq(messages.contactId, contactId), eq(messages.channel, 'sms'), eq(messages.direction, 'in'), eq(messages.fromAddress, phone), sql`${messages.provider} is not 'widget'`)

const NONE = { info: false, marketing: false }
/** What counts for one phone number. Null when nobody ever asked, such as for people who were imported. */
export function consentFor(contactId: string, phone: string): Consent | null {
  const asked = db.select({ at: activities.createdAt, meta: activities.meta }).from(activities).where(and(eq(activities.contactId, contactId), eq(activities.type, TYPE), sql`json_extract(${activities.meta}, '$.phone') = ${phone}`)).all().map(r => ({ ...r.meta, at: r.at }) as ConsentRecord)
  const said = db.select({ at: messages.createdAt, word: WORD }).from(messages).where(and(fromThem(contactId, phone), inArray(WORD, [...STOP, ...START]))).all().map((r): ConsentRecord => ({ at: r.at, how: 'text', phone, ...NONE, info: START.includes(r.word), note: r.word.toUpperCase() }))
  const records = [...asked, ...said].sort((a, b) => a.at - b.at)
  let now: Omit<Consent, 'records'> | null = null, before = NONE
  for (const { texts: _, ip: _ip, browser: _browser, ...r } of records) {
    const has: { info: boolean; marketing: boolean } = now ?? NONE
    if (r.how === 'text' && !r.info) { before = has.info || has.marketing ? has : before; now = { ...r, ...NONE, state: 'stopped' } }
    // START brings back what they had agreed to before.
    else if (r.info || r.marketing) now = { ...r, info: has.info || r.info || (r.how === 'text' && before.info), marketing: has.marketing || r.marketing || (r.how === 'text' && before.marketing), state: 'yes' }
    // Leaving a box empty does not take back an earlier yes.
    else if (!now) now = { ...r, state: 'no' }
  }
  return now && { ...now, records: records.reverse() }
}
export const phonesOf = (contactId: string) => { const c = db.select({ phone: contacts.phone, more: contacts.additionalPhones }).from(contacts).where(eq(contacts.id, contactId)).get(); return c ? [c.phone, ...c.more].filter(p => p != null) : [] }
/** Where a text goes when nobody says which number. With more than one that is the one they last texted from, or one they agreed to get texts at. */
export function textNumberOf(contactId: string): string | null {
  const phones = phonesOf(contactId)
  if (phones.length < 2) return phones[0] ?? null
  const last = db.select({ from: messages.fromAddress }).from(messages).where(and(eq(messages.contactId, contactId), eq(messages.channel, 'sms'), eq(messages.direction, 'in'))).orderBy(desc(messages.createdAt)).limit(1).get()?.from
  return phones.find(p => p === last) ?? phones.find(p => consentFor(contactId, p)?.state === 'yes') ?? phones[0]
}
/** For showing: the number texts go to, or the first other one that anything is known about. */
export const consentOf = (contactId: string): Consent | null => { for (const phone of new Set([textNumberOf(contactId), ...phonesOf(contactId)])) if (phone) { const c = consentFor(contactId, phone); if (c) return c } return null }

/** Someone who texts us first may be answered. Longer than this after their last text, it is no answer any more. */
const ANSWER = 86_400_000
/** Practice texts go nowhere, so nobody has to be asked for those. */
const reallyTexts = () => (duty.mine() ? readyState() != null : duty.reach()?.phone != null)
/** `offer`: it advertises something. That needs the box for marketing, and anything else the one for information: each stands for its own, and so it was registered. `really`: as if texts were not practice. */
type Kind = { offer?: boolean; really?: boolean }
/** Why nothing automatic may text this number, or null. What the owner writes by hand is up to them. */
export function heldBack(contactId: string, phone?: string | null, { offer = false, really = reallyTexts() }: Kind = {}): string | null {
  const number = phone ?? textNumberOf(contactId), c = number ? consentFor(contactId, number) : null
  // Whoever really has it never agreed to anything.
  if (number && wrongNumbers(contactId).has(`${contactId} ${number}`)) return wrongNumberText(number, getContact(contactId).name, ', so nothing automatic texts it')
  if (!number || (offer ? c?.marketing : c?.info) || (!c && !really)) return null
  const who = db.select({ first: contacts.firstName, sample: contacts.sample }).from(contacts).where(eq(contacts.id, contactId)).get(), name = who?.first || 'This person'
  if (!c && who?.sample) return null
  if (c?.state === 'stopped') return `${name} texted STOP, so nothing automatic texts them until they text START`
  // Writing to us asks for an answer, and not for offers.
  if (!offer && db.select({ id: messages.id }).from(messages).where(and(fromThem(contactId, number), gt(messages.createdAt, Date.now() - ANSWER))).limit(1).get()) return null
  // A number from an imported list is no yes, and the registration for business texting promises that nobody is texted without one.
  if (!c) return `Nobody has asked ${who?.first || 'them'} yet whether they want texts, so nothing automatic texts them. If they agreed somewhere, write it down under "Texts" on their page. You can still text them yourself`
  if (c.state === 'yes') return `${name} agreed to ${offer ? 'reminders and answers by text, but not to offers' : 'offers by text, but not to reminders and answers'}. You can still text them yourself`
  return `${name} gave a phone number but did not agree to automated texts. You can still text them yourself`
}

/** Who among many is held back, all with a number. Most were never asked and never wrote, and those are not looked up one by one. */
export function heldBackAmong<T extends { id: string; sample: boolean }>(people: T[], { offer = false, really = reallyTexts() }: Kind = {}): T[] {
  const known = new Set(db.all<{ id: string }>(sql`select contact_id id from ${activities} where ${activities.type} = ${TYPE} union select contact_id from ${messages} where ${messages.channel} = 'sms' and ${messages.direction} = 'in'`).map(r => r.id))
  return people.filter(p => (known.has(p.id) ? heldBack(p.id, undefined, { offer, really }) != null : really && !p.sample))
}

const FORMS: ConsentRecord['how'][] = ['website', 'join', 'booking', 'form']
/** When somebody first ticked a box for texts on one of our forms, or null. */
export const agreedOnForm = (contactId: string, phone: string): number | null => consentFor(contactId, phone)?.records.findLast(r => (r.info || r.marketing) && FORMS.includes(r.how))?.at ?? null
const agreed: ((contactId: string, phone: string) => void)[] = []
/** Called when somebody ticked a box for texts on a form. */
export const onAgreed = (fn: (contactId: string, phone: string) => void) => { agreed.push(fn) }

const VALUE = 'text_consent'
/** Keeps what filters read in step with the records. */
export function refreshConsent(contactId: string) {
  const row = db.select({ custom: contacts.custom }).from(contacts).where(eq(contacts.id, contactId)).get()
  if (!row) return
  const c = consentOf(contactId), value = c ? (c.state !== 'yes' ? 'none' : c.info && c.marketing ? 'all' : c.info ? 'info' : 'marketing') : undefined
  if (row.custom[VALUE] === value) return
  const { [VALUE]: _, ...rest } = row.custom
  db.update(contacts).set({ custom: value ? { ...rest, [VALUE]: value } : rest }).where(eq(contacts.id, contactId)).run()
  emit('contact.updated', { contactId, data: { fields: ['contact.text_consent'] } })
  changed('contacts')
}

const place = (page: string | undefined) => (page && URL.canParse(page) ? new URL(page).hostname.replace(/^www\./, '') : 'your page')
/** Writes down that somebody was asked, and what they said. */
export function noteConsent(contactId: string, record: Omit<ConsentRecord, 'at'> & { at?: number }) {
  const { at = Date.now(), ...meta } = record, yes = record.info || record.marketing
  logActivity({ type: TYPE, title: record.how === 'text' ? `Texted ${record.note}` : !yes ? 'Gave a phone number without agreeing to texts' : record.how === 'you' ? `Agreed to texts, written down by ${acting()?.name || 'you'}` : record.how === 'booking' ? 'Agreed to texts when booking' : record.how === 'form' ? `Agreed to texts in a form on ${place(record.page)}` : `Agreed to texts on ${place(record.page)}`, contactId, createdAt: at, meta })
  refreshConsent(contactId)
  if (yes && FORMS.includes(record.how)) for (const fn of agreed) fn(contactId, record.phone)
}
/** What somebody ticked or left empty next to their phone number on one of our forms. `knew`: who had that number before. */
export function noteAsked(contactId: string, knew: string | undefined, { info, marketing, texts, links, ip, browser }: Agreed, where: Pick<ConsentRecord, 'at' | 'how' | 'phone' | 'page'>) {
  const yes = info || marketing
  // A number that was here before came with whatever they agreed to back then. Leaving the boxes empty now takes nothing back.
  if (!yes && (knew || consentFor(contactId, where.phone))) return
  noteConsent(knew ?? contactId, { ...where, info, marketing, texts: { info: plainConsent(texts.info, links), marketing: plainConsent(texts.marketing, links) }, ...(yes && { ip, browser }) })
}
/** The owner says where a whole list agreed. Written down for each person, so the proof stays with them. Whoever texted STOP, or was asked and left the boxes empty, stays out. */
export function noteConsentFor(ids: string[], how: string, marketing: boolean) {
  const out = { noted: 0, had: 0, stopped: 0, declined: 0, noPhone: 0 }
  runAs({ ...currentActor(), depth: 99 }, () => db.transaction(() => {
    for (const id of ids) {
      const phone = phonesOf(id)[0], c = phone ? consentFor(id, phone) : null
      if (!phone) out.noPhone++
      else if (c?.state === 'stopped') out.stopped++
      else if (c?.state === 'no') out.declined++
      else if (c?.info && (c.marketing || !marketing)) out.had++
      else { noteConsent(id, { how: 'you', phone, info: true, marketing, note: how }); out.noted++ }
    }
  }))
  return out
}
/** Everyone with a yes on record, for showing how many there are. */
export const countAgreed = () => db.select({ n: sql<number>`count(*)` }).from(contacts).where(sql`json_extract(${contacts.custom}, '$.text_consent') in ('all', 'info', 'marketing')`).get()!.n

const AI_CALL_TYPE = 'ai_call_consent', AI_CALL_VALUE = 'ai_call_consent'
export function aiCallConsentFor(contactId: string, phone: string): AiCallConsent | null {
  const asked = db.select({ at: activities.createdAt, meta: activities.meta }).from(activities).where(and(eq(activities.contactId, contactId), eq(activities.type, AI_CALL_TYPE), sql`json_extract(${activities.meta}, '$.phone') = ${phone}`)).all().map(r => ({ ...r.meta, at: r.at }) as AiCallConsentRecord)
  if (!asked.length) return null
  const stops = db.select({ at: messages.createdAt }).from(messages).where(and(fromThem(contactId, phone), inArray(WORD, STOP))).all().map((r): AiCallConsentRecord => ({ at: r.at, how: 'text', phone, agreed: false }))
  const records = [...asked, ...stops].sort((a, b) => a.at - b.at)
  let now: Omit<AiCallConsent, 'records'> | null = null
  for (const { text: _, ip: _ip, browser: _browser, agreed: yes, ...r } of records) {
    if (yes) now = { ...r, state: 'yes' }
    else if (r.how === 'you' || (r.how === 'text' && now?.state === 'yes')) now = { ...r, state: 'stopped' }
    else if (!now) now = { ...r, state: 'no' }
  }
  return now && { ...now, records: records.reverse() }
}
export const aiCallConsentOf = (contactId: string): AiCallConsent | null => {
  for (const phone of phonesOf(contactId)) { const c = aiCallConsentFor(contactId, phone); if (c) return c }
  return null
}
export function refreshAiCallConsent(contactId: string) {
  const row = db.select({ custom: contacts.custom }).from(contacts).where(eq(contacts.id, contactId)).get()
  if (!row) return
  const c = aiCallConsentOf(contactId), value = c ? (c.state === 'yes' ? 'yes' : 'none') : undefined
  if (row.custom[AI_CALL_VALUE] === value) return
  const { [AI_CALL_VALUE]: _, ...rest } = row.custom
  db.update(contacts).set({ custom: value ? { ...rest, [AI_CALL_VALUE]: value } : rest }).where(eq(contacts.id, contactId)).run()
  emit('contact.updated', { contactId, data: { fields: ['contact.ai_call_consent'] } })
  changed('contacts')
}
export function noteAiCallConsent(contactId: string, record: Omit<AiCallConsentRecord, 'at'> & { at?: number }) {
  const { at = Date.now(), ...meta } = record, yes = record.agreed
  logActivity({ type: AI_CALL_TYPE, title: !yes ? (record.how === 'you' ? `Wants no more AI calls, written down by ${acting()?.name || 'you'}` : 'Gave a phone number without agreeing to AI calls') : record.how === 'you' ? `Agreed to AI calls, written down by ${acting()?.name || 'you'}` : record.how === 'booking' ? 'Agreed to AI calls when booking' : record.how === 'form' ? `Agreed to AI calls in a form on ${place(record.page)}` : `Agreed to AI calls on ${place(record.page)}`, contactId, createdAt: at, meta })
  refreshAiCallConsent(contactId)
}
export function noteAiCallAsked(contactId: string, knew: string | undefined, { aiCalls, texts, links, ip, browser }: Agreed, where: Pick<AiCallConsentRecord, 'at' | 'how' | 'phone' | 'page'>) {
  const yes = !!aiCalls
  if (!yes && (knew || aiCallConsentFor(contactId, where.phone))) return
  noteAiCallConsent(knew ?? contactId, { ...where, agreed: yes, ...(texts.aiCalls && { text: plainConsent(texts.aiCalls, links) }), ...(yes && { ip, browser }) })
}
export function aiCallHeldBack(contactId: string, phone?: string | null, { really = true }: { really?: boolean } = {}): string | null {
  const number = phone ?? phonesOf(contactId)[0] ?? null, c = number ? aiCallConsentFor(contactId, number) : null
  if (number && wrongNumbers(contactId).has(`${contactId} ${number}`)) return wrongNumberText(number, getContact(contactId).name, ', so nothing automatic makes AI calls to it')
  if (!number || c?.state === 'yes' || (!c && !really)) return null
  const who = db.select({ first: contacts.firstName, sample: contacts.sample }).from(contacts).where(eq(contacts.id, contactId)).get(), name = who?.first || 'This person'
  if (!c && who?.sample) return null
  if (!c) return `Nobody has asked ${who?.first || 'them'} yet whether they agree to AI calls, so nothing automatic makes AI calls to them. If they agreed somewhere, write it down under "AI calls" on their page. You can still call them yourself`
  return `${name} ${c.state === 'stopped' ? 'wants no more AI calls' : 'gave a phone number but did not agree to AI calls'}. You can still call them yourself`
}
export function aiCallHeldBackAmong<T extends { id: string; sample: boolean }>(people: T[], { really = true }: { really?: boolean } = {}): T[] {
  const known = new Set(db.all<{ id: string }>(sql`select contact_id id from ${activities} where ${activities.type} = ${AI_CALL_TYPE}`).map(r => r.id))
  return people.filter(p => (known.has(p.id) ? aiCallHeldBack(p.id, undefined, { really }) != null : really && !p.sample))
}
