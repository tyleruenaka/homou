import { and, eq, inArray, like, ne } from 'drizzle-orm'
import type { z } from 'zod'
import type { importRow } from '../../shared/inputs.ts'
import type { Give } from '../../shared/team.ts'
import type { Contact, ContactView, Tag } from '../../shared/types.ts'
import { companies, contacts, db, messages, trash, withDeleted } from '../db/index.ts'
import { asSeen, changed, currentActor, emit, runAs } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { missingTags, render } from '../lib/merge.ts'
import { inParts } from '../lib/parts.ts'
import { formatPhone, normalizeEmail, normalizePhone } from '../lib/phone.ts'
import { getSetting, setSetting } from '../lib/settings.ts'
import { openings, zonesOf } from '../lib/their-time.ts'
import { logActivity } from './activity.ts'
import { adder, assign, chooser, tellNew } from './assign.ts'
import { wrongNumbers } from './call-list.ts'
import { companyRecord } from './companies.ts'
import { consentFor, consentOf, heldBackAmong, noteConsent, phonesOf } from './consent.ts'
import { buildContext, inWords, personRecord } from './context.ts'
import { allContacts, clean, contactRecord, contactsById, contactStats, findOrCreateCompany, getContact, insertContacts, NO_STATS, setDnd, silentNumbers, updateContact, type ContactInput } from './contacts.ts'
import { beginMany, endMany, writtenMany } from './many.ts'
import { acting, alone, can, memberOf, noRight } from './members.ts'
import { cancelScheduled, fillTags, sendMessage } from './messages.ts'
import { blockedAs } from './never-email.ts'
import { projectFor } from './segments.ts'
import { addTag, resolveTag } from './tags.ts'
import { backForNow, catchUp } from './trash.ts'

/** In the order asked for. */
export function pickContacts(ids: string[]): ContactView[] {
  const found = ids.length > 500 ? new Map(allContacts().map(c => [c.id, c])) : contactsById(ids)
  return ids.map(id => found.get(id)).filter(c => c != null)
}

/** With what each of them said about texts, for a file. */
export const withConsent = (people: ContactView[]) => people.map(c => ({ ...c, consent: c.custom.text_consent ? consentOf(c.id) : null }))

/** The same rule sendMessage has, so nobody is counted who could not be written to. */
const isEmail = (v: string | null | undefined) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v ?? '')

/** "Dan" and "Daniel" at one number may be the same person. "Dan" and "Ana" are not. */
function sameName(row: ContactInput, firstName: string) {
  const first = (name = '') => name.normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase().split(/\s+/)[0]
  const a = first(row.firstName || (row.lastName ? '' : row.name)), b = first(firstName)
  return !a || !b || a.startsWith(b) || b.startsWith(a)
}

type Texts = NonNullable<z.infer<typeof importRow>['texts']>
/** What a file says about texts. A yes only counts for a number nobody knows anything about yet, so it never takes the place of a no. A later no always counts. */
function takeConsent(contactId: string, said: Texts) {
  const phones = phonesOf(contactId), phone = said.phone ? normalizePhone(said.phone) : phones[0]
  // A yes for a number that is not theirs here says nothing about the one that is.
  if (!phone || !phones.includes(phone)) return
  const had = consentFor(contactId, phone), at = Math.min(said.at ?? Date.now(), Date.now()), { info, marketing } = said
  if (said.stopped) {
    if (had && at <= had.at) return
    noteConsent(contactId, { how: 'text', phone, info: false, marketing: false, note: 'STOP', at })
    setDnd(contactId, { sms: true }, 'Texted STOP. Texts turned off')
  // Written down by you, and not on a form: that would send them a text that confirms it.
  } else if (!had) noteConsent(contactId, { how: 'you', phone, info, marketing, note: said.where || 'From an imported file', at })
  else if (!info && !marketing && had.state === 'yes' && at > had.at) setDnd(contactId, { sms: true }, 'Did not agree to texts, says an imported file')
}

export type ImportResult = { added: string[]; updated: string[]; /** Were deleted and are here again, with everything there was. */ back: string[]; skipped: number; /** They belong to somebody whose contacts this person does not see, so nothing was changed. */ taken: number; problems: { row: number; name: string; reason: string }[] }
/**
 * Adds or updates many people at once. Matches on email, then on phone unless the first names differ. Blank cells
 * never erase anything, and a second email or phone is kept as an extra one instead of replacing the first. Whoever was
 * deleted comes back instead of being added a second time.
 */
export function importContacts(input: { rows: (ContactInput & { texts?: Texts })[]; tags?: string[]; updateExisting?: boolean; source?: string; /** Whose the new ones are when the file does not say it. Left out, whoever imports them. */ whose?: () => string | null; added?: Set<string> }): ImportResult {
  const out: ImportResult = { added: [], updated: [], back: [], skipped: 0, taken: 0, problems: [] }
  // At this depth automations stay quiet, so an import never texts thousands of people.
  return runAs({ ...currentActor(), depth: 99 }, () => db.transaction(() => {
    const owner = new Map<string, string>()
    const claim = (id: string, addresses: (string | null | undefined)[]) => { for (const a of addresses) if (a && !owner.has(a)) owner.set(a, id) }
    const firstNames = new Map<string, string>(), away = new Set(db.select({ id: trash.id }).from(trash).all().map(t => t.id))
    // Whoever is here comes first, should somebody deleted have the same address.
    const everybody = withDeleted(() => db.select({ id: contacts.id, firstName: contacts.firstName, email: contacts.email, phone: contacts.phone, additionalEmails: contacts.additionalEmails, additionalPhones: contacts.additionalPhones }).from(contacts).all())
    for (const c of away.size ? everybody.toSorted((a, b) => Number(away.has(a.id)) - Number(away.has(b.id))) : everybody) { firstNames.set(c.id, c.firstName); claim(c.id, [c.email, c.phone, ...c.additionalEmails, ...c.additionalPhones]) }
    // A file names the same few tags and companies over and over.
    const once = <T, M extends unknown[]>(find: (name: string, ...more: M) => T) => { const known = new Map<string, T>(); return (name: string, ...more: M) => { const key = name.trim().toLowerCase(); if (!known.has(key)) known.set(key, find(name.trim(), ...more)); return known.get(key)! } }
    const tagOf = once(resolveTag), companyOf = once((name, row: ContactInput) => findOrCreateCompany(name, null, projectFor(row)))
    // New people are put in together. Someone further down who turns out to be one of them needs them to be there.
    const fresh: { id: string; values: Partial<Contact>; tags: Tag[] }[] = [], waiting = new Set<string>()
    const putIn = () => { insertContacts(fresh.splice(0)); waiting.clear() }
    // An address finds everybody. Who belongs to a colleague is left alone, and not named.
    const { eyes } = currentActor(), hidden = eyes && eyes.sees !== 'all' ? (() => { const theirs = asSeen(() => new Set(withDeleted(() => db.select({ id: contacts.id }).from(contacts).all()).map(c => c.id))), gone = asSeen(() => new Set(db.select({ id: trash.id }).from(trash).all().map(t => t.id))); return (id: string) => firstNames.has(id) && !added.has(id) && (!theirs.has(id) || (away.has(id) && !gone.has(id))) })() : () => false
    const added = input.added ?? new Set<string>(), gives = new Map<string, string[]>()
    const person = (id: string) => { if (waiting.has(id)) putIn(); return withDeleted(() => getContact(id)) }
    const nameOf = (id: string) => (hidden(id) ? 'somebody in your team' : `${person(id).name}${away.has(id) ? ', who is deleted' : ''}`)

    const asked: [id: string, said: Texts][] = []
    input.rows.forEach(({ texts, ...raw }, i) => {
      const row: ContactInput = Object.fromEntries(Object.entries(raw).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length)))
      const label = row.name || `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim() || row.email || row.phone || 'Blank row'
      const problem = (reason: string) => { out.problems.push({ row: i + 1, name: label, reason }) }
      const { tags: rowTags = [], email: _email, phone: _phone, additionalEmails = [], additionalPhones = [], ...values } = row
      const usable = (given: (string | null | undefined)[], normal: (v: string) => string | null, what: string) => [...new Set(given.flatMap(v => {
        const address = v ? normal(v) : null
        if (v && !address) problem(`"${v}" is not a valid ${what}, so it was left out`)
        return address ?? []
      }))]
      // Only what is written down about texts says whether they agreed.
      if (values.custom) { const { text_consent: _, ai_call_consent: __, ...custom } = values.custom; values.custom = custom }
      const emails = usable([row.email, ...additionalEmails], v => { const e = normalizeEmail(v); return isEmail(e) ? e : null }, 'email'), phones = usable([row.phone, ...additionalPhones], normalizePhone, 'phone number')
      const whose = (addresses: string[]) => addresses.map(a => owner.get(a)).find(id => id != null)
      const byEmail = whose(emails), known = whose(phones)
      // An office or a family often shares one number. Two people must not become one because of it.
      const byPhone = known && known !== byEmail && !sameName(row, firstNames.get(known)!) ? undefined : known
      if (byEmail && byPhone && byEmail !== byPhone) return problem(`The email belongs to ${nameOf(byEmail)} but the phone belongs to ${nameOf(byPhone)}. Nothing was changed`)
      const match = byEmail ?? byPhone
      const free = (addresses: string[]) => addresses.filter(a => {
        const other = owner.get(a)
        if (!other || other === match) return true
        problem(`${a.startsWith('+') ? formatPhone(a) : a} already belongs to ${nameOf(other)}, so it was left out`)
      })
      const tags = [...rowTags, ...(input.tags ?? [])].filter(t => t.trim()), no = Object.fromEntries(Object.entries(values.dnd ?? {}).filter(([, on]) => on))
      if (!match) {
        const [email = null, ...additionalEmails] = free(emails), [phone = null, ...additionalPhones] = free(phones)
        if (!values.name && !values.firstName && !values.lastName && !email && !phone) return problem('No name, email or phone number')
        const id = crypto.randomUUID(), { companyName, ...rest } = values
        const cleaned = clean(rest)
        added.add(id)
        fresh.push({ id, values: { source: input.source, ...(companyName?.trim() ? { companyId: companyOf(companyName, rest) } : {}), ...cleaned, assignedId: cleaned.assignedId ?? (input.whose ? input.whose() : adder()), email, additionalEmails, phone, additionalPhones }, tags: tags.map(tagOf) })
        waiting.add(id)
        firstNames.set(id, cleaned.firstName ?? '')
        claim(id, [email, ...additionalEmails, phone, ...additionalPhones])
        out.added.push(id)
        if (texts) asked.push([id, texts])
        return
      }
      if (hidden(match)) { out.taken++; return }
      const back = away.delete(match)
      if (back) { backForNow(match); out.back.push(match) }
      if (!input.updateExisting) {
        if (added.has(match) && Object.keys(no).length) setDnd(person(match).id, no)
        if (added.has(match) && texts?.stopped) asked.push([match, texts])
        if (!back) out.skipped++
        return
      }
      const before = person(match)
      try {
        db.transaction(() => {
          // "Dan" is the same Dan Okafor. Splitting it like a full name would blank his last name.
          if (values.name && !/\s/.test(values.name.trim()) && !values.firstName && !values.lastName) { values.firstName = values.name.trim(); delete values.name }
          const all = (...addresses: (string | null)[]) => [...new Set(addresses.filter(a => a != null))]
          const [email = null, ...additionalEmails] = all(before.email, ...before.additionalEmails, ...free(emails)), [phone = null, ...additionalPhones] = all(before.phone, ...before.additionalPhones, ...free(phones))
          const { assignedId, ...rest } = values
          if (assignedId && assignedId !== before.assignedId) gives.set(assignedId, [...gives.get(assignedId) ?? [], match])
          firstNames.set(match, updateContact(match, { ...rest, ...(values.dnd && { dnd: { ...before.dnd, ...no } }), email, additionalEmails, phone, additionalPhones }).firstName)
          for (const t of tags) addTag(match, t)
          claim(match, [email, ...additionalEmails, phone, ...additionalPhones])
          out.updated.push(match)
        })
        if (texts) asked.push([match, texts])
      } catch (err) {
        if (!(err instanceof AppError)) throw err
        problem(err.message)
      }
    })
    putIn()
    for (const [id, ids] of gives) assign({ what: 'contacts', ids, to: { kind: 'member', id } })
    if (out.back.length) catchUp(out.back)
    for (const [id, said] of asked) takeConsent(id, said)
    out.updated = [...new Set(out.updated)]
    return out
  }))
}

/** The same for a file with tens of thousands of people. The row numbers stay those of the whole file. */
export async function importMany({ to, ...input }: Omit<Parameters<typeof importContacts>[0], 'whose' | 'added'> & { /** Whose the new ones are when the file does not say it. */ to?: Give }): Promise<ImportResult> {
  const me = acting(), choose = to ? chooser(to) : null, sofar = new Set<string>()
  if (me && to && !(to.kind === 'member' && to.id === me.id) && !can(me, 'give')) throw noRight('give')
  const parts = await inParts(input.rows, 500, (rows, from) => { const r = importContacts({ ...input, rows, added: sofar, ...(choose && { whose: () => choose({ contactId: null, opportunityId: null }) ?? null }) }); return { ...r, problems: r.problems.map(p => ({ ...p, row: p.row + from })) } })
  const added = parts.flatMap(p => p.added)
  tellNew(added)
  return { added, back: parts.flatMap(p => p.back), updated: [...new Set(parts.flatMap(p => p.updated))], skipped: parts.reduce((n, p) => n + p.skipped, 0), taken: parts.reduce((n, p) => n + p.taken, 0), problems: parts.flatMap(p => p.problems) }
}

/** Moves people from one type to another, such as cold leads to leads. Anyone of a third type stays what they are. Returns who changed, so it can be undone exactly. */
export function changeType(ids: string[], from: Contact['type'], to: Contact['type']): string[] {
  const fits = new Set(db.select({ id: contacts.id }).from(contacts).where(eq(contacts.type, from)).all().map(r => r.id)), moved = ids.filter(id => fits.has(id))
  db.transaction(tx => {
    for (const contactId of moved) {
      tx.update(contacts).set({ type: to }).where(eq(contacts.id, contactId)).run()
      logActivity({ type: 'contact_updated', title: 'Contact updated', contactId, meta: { changes: { type: { from, to } } } })
      emit('contact.updated', { contactId, data: { fields: ['contact.type'] } })
    }
  })
  if (moved.length) changed('contacts', 'companies', 'conversations')
  return moved
}

export type DuplicateGroup = { reason: string; contacts: ContactView[] }
const pairs = (ids: string[]) => ids.flatMap((a, i) => ids.slice(i + 1).map(b => [a, b].sort().join('|')))
/** People who look like the same person, strongest signs first. */
export function findDuplicates(): DuplicateGroup[] {
  const all = allContacts()
  const dismissed = new Set(getSetting<string[]>('not_duplicates') ?? [])
  const seen = new Set<string>()
  const out: DuplicateGroup[] = []
  const add = (reason: string, group: ContactView[]) => {
    const people = [...new Map(group.map(c => [c.id, c])).values()]
    const keys = pairs(people.map(c => c.id))
    // Two cold leads with one name are most likely two people, and there can be thousands of them.
    if (people.length < 2 || people.length > 20 || people.every(c => c.type === 'cold') || keys.every(k => dismissed.has(k) || seen.has(k))) return
    for (const k of keys) seen.add(k)
    out.push({ reason, contacts: people.sort((a, b) => a.createdAt - b.createdAt) })
  }
  const by = (reason: string, keysOf: (c: ContactView) => (string | null | undefined | false)[]) => {
    const groups = new Map<string, ContactView[]>()
    for (const c of all) for (const k of new Set(keysOf(c))) if (k) groups.set(k, [...(groups.get(k) ?? []), c])
    for (const g of groups.values()) add(reason, g)
  }
  const word = (s: string) => s.trim().toLowerCase()
  by('Same email', c => [c.email, ...c.additionalEmails])
  by('Same phone', c => [c.phone, ...c.additionalPhones])
  by('Same name', c => [c.firstName && c.lastName && word(`${c.firstName} ${c.lastName}`)])
  // Dan and Daniel Okafor at the same company.
  const families = Map.groupBy(all.filter(c => c.companyId && c.lastName && c.firstName), c => `${c.companyId} ${word(c.lastName)}`)
  // The very same name is a group of its own above.
  for (const g of families.values()) for (const a of g) for (const b of g) if (word(a.firstName) !== word(b.firstName) && word(b.firstName).startsWith(word(a.firstName))) add('Similar name, same company', [a, b])
  return out
}
/** `back` takes that back. */
export function dismissDuplicates(ids: string[], back = false) {
  const these = new Set(pairs(ids)), others = (getSetting<string[]>('not_duplicates') ?? []).filter(k => !these.has(k))
  setSetting('not_duplicates', back ? others : [...others, ...these])
  changed('contacts')
}

/** buildContext for each of them. What they share is worked out once, or a message to thousands would be checked for seconds after every word. */
function* contextsOf(people: ContactView[]) {
  const shared = buildContext(), stats = contactStats(people.map(c => c.id)), firms = new Map(db.select().from(companies).all().map(c => [c.id, c]))
  const team = !alone(), persons = new Map<string | null, Record<string, unknown>>(), person = (id: string | null) => persons.get(id) ?? persons.set(id, personRecord(memberOf(id))).get(id)!
  for (const c of people) { const firm = firms.get(c.companyId ?? ''); yield { ...shared, ...(team && { assigned: person(c.assignedId) }), contact: contactRecord(c, stats.get(c.id) ?? NO_STATS), company: firm ? companyRecord(firm) : {} } }
}
export type ManyMessage = { ids: string[]; channel: 'sms' | 'email'; subject?: string; body: string; html?: string; /** Your numbers the texts go out from. */ fromNumbers?: string[]; /** The text offers something, and is no reminder or answer. */ offer?: boolean }
/** Said once to everybody, unless you say it in your own words. */
const STOP_LINE = '\nReply STOP to opt out.'
/** "Text STOP to opt out" says it, "Stop by our shop" does not. */
const saysStop = (text: string) => /\b(reply|respond|text|txt|send|write|answer|type|say)\b(\s+(with|us|back|me|the|word))*\s*:?\s*["'“‘]?stop\b(?!\s+by\b)/i.test(text) || /\bSTOP\b["'”’]?\s*($|[.,;)=]|(to|2|if|and|for|any ?time)\b)/.test(text)
/** Whom a real text has told how to stop. One that was only practiced never reached them, and "Running late" told them nothing. */
const told = () => new Set(db.select({ id: messages.contactId, body: messages.body }).from(messages).where(and(eq(messages.channel, 'sms'), eq(messages.direction, 'out'), ne(messages.provider, 'practice'), inArray(messages.status, ['scheduled', 'sending', 'sent', 'delivered']), like(messages.body, '%stop%'))).all().filter(m => saysStop(m.body)).map(m => m.id))
/** The first message goes out this long after the click, one a second from then on. */
const HEAD_START = 5_000, SPACING = 1_000
/** Who a mass message would reach, and what the first person would see. */
export function checkMany({ ids, channel, subject, body, html, offer }: ManyMessage) {
  const people = pickContacts([...new Set(ids)]), sms = channel === 'sms'
  // A number that said STOP said it for everybody who shares it.
  const silent = sms ? silentNumbers('sms') : null, no = new Set(people.filter(c => c.dnd.all || c.dnd[channel] || (c.phone && silent?.has(c.phone))))
  const optedOut = [...no], asked = people.filter(c => !no.has(c))
  const noAddress = asked.filter(c => !(sms ? c.phone : isEmail(c.email)))
  // One text you write to one person is an answer. The same one to many is not. It is the same with emails and the never-email list.
  const notAgreed = sms ? heldBackAmong(asked.filter(c => c.phone && !['all', offer ? 'marketing' : 'info'].includes(String(c.custom.text_consent))), { offer }) : []
  const blocked = sms ? [] : asked.filter(c => c.email && blockedAs(c.email))
  // Whoever really has that number never agreed to anything.
  const strangers = sms ? wrongNumbers() : null, wrong = strangers?.size ? asked.filter(c => strangers.has(`${c.id} ${c.phone}`) && !notAgreed.includes(c)) : []
  const out = new Set([...optedOut, ...noAddress, ...notAgreed, ...blocked, ...wrong]), seen = new Set<string>()
  // A family with one phone gets it once.
  const same = people.filter(c => { if (out.has(c)) return false; const at = (sms ? c.phone : c.email?.toLowerCase())!; return seen.has(at) || !seen.add(at) })
  for (const c of same) out.add(c)
  const ready = people.filter(c => !out.has(c))
  const blanks = new Map<string, number>()
  const text = `${subject ?? ''} ${html ?? body}`
  if (text.includes('{{')) for (const ctx of contextsOf(ready)) for (const tag of missingTags(text, ctx)) blanks.set(tag, (blanks.get(tag) ?? 0) + 1)
  const first = ready[0] ? inWords(buildContext({ contactId: ready[0].id })) : null, had = sms && !saysStop(body) ? told() : null, needStop = had ? ready.filter(c => !had.has(c.id)) : []
  const now = Date.now(), opens = openings(now), night = sms ? ready.map(c => opens(zonesOf(c.timezone, c.phone))).filter(at => at > now) : []
  return {
    ready: ready.map(c => c.id), optedOut: optedOut.length, noAddress: noAddress.length, notAgreed: notAgreed.length, blocked: blocked.length, wrong: wrong.length, same: same.length, practice: ready.filter(c => c.sample).length,
    /** In practice everybody gets it. These would not, once it is real. */
    unasked: sms ? heldBackAmong(ready, { offer, really: true }).length : 0,
    /** How many were never told how to stop. Theirs gets the line about STOP. */
    needStop: needStop.length,
    /** It is night where they are, so theirs wait. */
    night: night.length ? { count: night.length, first: Math.min(...night) } : null,
    blanks: [...blanks].map(([tag, count]) => ({ tag, count })),
    example: first && { name: ready[0].name, subject: render(subject, first), body: render(body, first) + (needStop[0] === ready[0] ? STOP_LINE : '') },
  }
}
/**
 * Writes down one message each, a second apart so phone carriers and Gmail do not treat it as spam. Someone it cannot be sent to is left
 * out and named. `id` is made by the window it is sent from, so a second click or a request that is sent again changes nothing.
 */
export function messageMany({ id: sendId = crypto.randomUUID(), ...input }: ManyMessage & { id?: string }): Promise<Written> {
  const id = `many:${sendId}`, before = writing.get(id) ?? writeMany(id, input).finally(() => writing.delete(id))
  writing.set(id, before)
  return before
}
type Written = { id: string; messageIds: string[]; skipped: { name: string; reason: string }[] }
/** Being written down right now. The same one again waits for it, and does not start over. */
const writing = new Map<string, Promise<Written>>()
async function writeMany(id: string, input: ManyMessage): Promise<Written> {
  const { channel, subject, body, html, fromNumbers, offer } = input, before = writtenMany(id)
  if (before.length) return { id, messageIds: before, skipped: [] }
  const messageIds: string[] = [], skipped: { name: string; reason: string }[] = []
  let problem: AppError | undefined
  // One shared id, so the rest can be found and stopped together later on.
  const batch = { ...currentActor(), runId: id }
  const { ready } = checkMany({ ...input, body: '', subject: '', html: '' })
  if (!ready.length) throw new AppError(`None of them can get this ${channel === 'sms' ? 'text' : 'email'}`)
  const sms = channel === 'sms', had = sms && !saysStop(body) ? told() : null, start = Date.now() + HEAD_START, opens = openings(start), at = new Map<number, number>()
  beginMany(id)
  try {
    for (const contactId of ready) {
      const ctx = inWords(buildContext({ contactId })), from = sms ? opens(zonesOf(ctx.contact.timezone, ctx.contact.phone_raw)) : start, n = at.get(from) ?? 0
      try {
        const m = await runAs(batch, () => sendMessage({ contactId, channel, fromNumbers, offer, body: render(body, ctx) + (had && !had.has(contactId) && render(body, ctx).trim() ? STOP_LINE : ''), ...(sms ? {} : { subject: render(subject, ctx), html: html ? fillTags(contactId, [html], true).texts[0] : undefined }), scheduledAt: from + n * SPACING }))
        messageIds.push(m.id)
        at.set(from, n + 1)
        // With thousands of them everybody else gets an answer in between.
        if (messageIds.length % 50 === 0) await new Promise(resolve => setImmediate(resolve))
      } catch (err) {
        if (!(err instanceof AppError)) throw err
        problem ??= err
        skipped.push({ name: ctx.contact.name, reason: err.message })
      }
    }
  } catch (err) {
    stopMany(writtenMany(id))
    endMany(id, false)
    throw err
  }
  endMany(id, messageIds.length > 0)
  // Nobody at all means something is wrong with the message or the connection, not with a person.
  if (!messageIds.length && problem) throw problem
  return { id, messageIds, skipped }
}
/** Stops the ones that have not gone out yet. */
export function stopMany(messageIds: string[]) {
  let stopped = 0
  // Also for somebody who was deleted, or it would go out after all once they are back.
  withDeleted(() => { for (const id of messageIds) try { cancelScheduled(id); stopped++ } catch { /* already sent */ } })
  return stopped
}
