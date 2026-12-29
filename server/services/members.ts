import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { and, eq, gte, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import { FIRST_ID, MAILED, RIGHTS, type Eyes, type Give, type MemberLite, type NewContacts, type NoticeKind, type Right, type Share, type Shares, type Who } from '../../shared/team.ts'
import type { ConditionGroup } from '../../shared/types.ts'
import { withMe } from '../../shared/conditions.ts'
import { dayOffOn } from '../../shared/slots.ts'
import { appointments, assignLog, calls, contactFollowers, contacts, customFields, db, hiddenFrom, mailboxes, members, opportunities, tasks } from '../db/index.ts'
import { changed, currentActor } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { can } from '../lib/rights.ts'
import { getAccount, getSetting, setAccount } from '../lib/settings.ts'
import type { ContextIds } from './context.ts'
import { nextPerson } from './turns.ts'

/**
 * Who works in here. This is what every other part asks about people. Names are never read with SQL: the first person's name, email, phone and
 * signature stand in the setting `account`, as always, and `memberOf` puts them together.
 */
export type Person = typeof members.$inferSelect
const FIRST: Person = {
  id: FIRST_ID, name: '', email: null, phone: null, title: null, color: '#2563EB', photoId: null, role: 'owner', sees: 'all', rights: {}, status: 'active', short: '0', timezone: null, locale: null, hours: null, daysOff: [], awayUntil: null,
  signature: null, number: null, mailboxId: null, ringPhone: false, ringInHours: false, notices: {}, aiCapUsd: null, joinedAt: null, leftAt: null, leaving: null, createdAt: 0, updatedAt: 0,
}
function whole(row: Person): Person {
  if (row.id !== FIRST_ID) return row
  const a = getAccount()
  return { ...row, name: a.ownerName, email: a.ownerEmail || null, phone: a.ownerPhone || null, signature: a.emailSignature || null, timezone: row.timezone ?? a.timezone }
}

/** No second person, also not one who left. Then nothing anywhere may be different from a CRM for one. */
export const alone = () => !db.select({ id: members.id }).from(members).where(ne(members.id, FIRST_ID)).limit(1).get()
export const firstPerson = (): Person => whole(db.select().from(members).where(eq(members.id, FIRST_ID)).get() ?? FIRST)
/** Null: nobody by that id. The first person is always there. */
export function memberOf(id: string | null | undefined): Person | null {
  if (!id) return null
  if (id === FIRST_ID) return firstPerson()
  return db.select().from(members).where(eq(members.id, id)).get() ?? null
}
/** Everybody, the first person first and whoever left last. */
export function team(): Person[] {
  const others = db.select().from(members).where(ne(members.id, FIRST_ID)).orderBy(sql`${members.status} in ('left', 'leaving')`, members.createdAt, members.id).all()
  return [firstPerson(), ...others]
}
/** Who can be given something: whoever is here, and whoever was added and has not joined yet. */
export const isHere = (p: Pick<Person, 'status'>) => p.status === 'active' || p.status === 'invited'
export const isIn = (p: Pick<Person, 'status'>) => p.status !== 'left' && p.status !== 'leaving'
/** The person behind what is going on right now. Null: the CRM itself, or there is no team. */
export const acting = () => memberOf(currentActor().by)
/** What to call whoever this row says did it. Rows without a person are the first one's. */
export const nameOf = (memberId: string | null) => memberOf(memberId ?? FIRST_ID)?.name ?? ''
/** What to call a contact in front of somebody who does not see them. Whose they are is no secret, or nobody could be asked. */
export const whoseContact = (assignedId: string | null) => (assignedId ? `A contact of ${nameOf(assignedId).split(' ')[0]}'s` : 'A contact nobody has yet')

export { can }
export const isAdmin = (p: Pick<Person, 'role'>) => p.role !== 'member'
export const eyesOf = (p: Person): Eyes => (isAdmin(p) ? { id: p.id, sees: 'all', admin: true } : { id: p.id, sees: p.sees })
export const noRight = (right: Right | 'admin' | 'owner') => new AppError(right === 'admin' ? 'Only an admin can do this.' : right === 'owner' ? 'Only an owner can do this.' : `You need the right "${RIGHTS[right]}" for this. Ask an admin.`, { status: 403, code: 'no_right' })
/** A list, a template or a dashboard: everybody changes their own, and what is everybody's needs the right to set things up. */
export function assertOwn(row: { memberId: string | null }) {
  const me = acting()
  if (me && row.memberId !== me.id && !(row.memberId === null && can(me, 'setup'))) throw noRight('setup')
}

// ---- When they work ----

const local = (p: Person, now: number) => new TZDate(now, p.timezone ?? getAccount().timezone)
/** Said so themselves, or it is one of their days off. */
export function isAway(p: Person, now = Date.now()): boolean {
  if ((p.awayUntil ?? 0) > now) return true
  const off = p.daysOff.length ? dayOffOn(p.daysOff, format(local(p, now), 'yyyy-MM-dd')) : undefined
  return !!off && !off.hours
}
/** When they work on this day. Null: always. */
export function hoursOn(p: Person, now = Date.now()): { start: string; end: string }[] | null {
  const at = local(p, now)
  return dayOffOn(p.daysOff, format(at, 'yyyy-MM-dd'))?.hours ?? (p.hours && (p.hours[format(at, 'EEE').toLowerCase() as keyof typeof p.hours] ?? []))
}
/** Without hours of their own they always are. */
export function inHours(p: Person, now = Date.now()): boolean {
  const clock = format(local(p, now), 'HH:mm')
  return hoursOn(p, now)?.some(h => clock >= h.start && clock < h.end) ?? true
}
export function hoursLine(p: Person, now = Date.now()): string | null {
  if (!p.hours || dayOffOn(p.daysOff, format(local(p, now), 'yyyy-MM-dd'))) return null
  const spans: Record<string, string> = {}
  for (const [day, open] of Object.entries(p.hours)) for (const { start, end } of open) spans[`${start}-${end}`] = `${spans[`${start}-${end}`] ?? ''}${day[0].toUpperCase()}${day.slice(1)}`
  return [p.timezone ?? getAccount().timezone, ...Object.entries(spans).map(([at, days]) => at + days)].join(' ')
}
export const lite = (p: Person): MemberLite => ({ id: p.id, name: p.name, color: p.color, photoId: p.photoId, status: p.status, away: isAway(p), awayUntil: (p.awayUntil ?? 0) > Date.now() ? p.awayUntil : null })

// ---- Whom something is for ----

const ONE = (id: string | null | undefined) => (id ? [id] : [])
/** An own field of the type Teammate, or who took the call. */
function fromField(path: string, ids: ContextIds): string[] {
  if (path === 'call.answered_by') return ONE(ids.messageId && db.select({ id: calls.memberId }).from(calls).where(eq(calls.messageId, ids.messageId)).get()?.id)
  const [on, key] = path.split('.'), from = on === 'opportunity' ? ids.opportunityId && db.select({ custom: opportunities.custom }).from(opportunities).where(eq(opportunities.id, ids.opportunityId)).get() : on === 'contact' ? ids.contactId && db.select({ custom: contacts.custom }).from(contacts).where(eq(contacts.id, ids.contactId)).get() : null
  return from && typeof from.custom[key] === 'string' ? [from.custom[key] as string] : []
}
/** The ids of everybody this means and who is here, each once. */
export function who(w: Who, ids: ContextIds = {}): string[] {
  const all = team().filter(isHere), found = (() => {
    switch (w.kind) {
      case 'members': return w.ids
      case 'everyone': return all.map(p => p.id)
      case 'admins': return all.filter(isAdmin).map(p => p.id)
      case 'assigned': return ONE(ids.contactId && db.select({ id: contacts.assignedId }).from(contacts).where(eq(contacts.id, ids.contactId)).get()?.id)
      case 'deal': return ONE(ids.opportunityId && db.select({ id: opportunities.assignedId }).from(opportunities).where(eq(opportunities.id, ids.opportunityId)).get()?.id)
      case 'host': { const a = ids.appointmentId ? db.select({ id: appointments.assignedId, more: appointments.withIds }).from(appointments).where(eq(appointments.id, ids.appointmentId)).get() : null; return a ? [...ONE(a.id), ...a.more] : [] }
      case 'followers': return ids.contactId ? db.select({ id: contactFollowers.memberId }).from(contactFollowers).where(eq(contactFollowers.contactId, ids.contactId)).all().map(f => f.id) : []
      case 'field': return fromField(w.path, ids)
    }
  })()
  return all.filter(p => found.includes(p.id)).map(p => p.id)
}
/** Who hears of this contact as well while all of these are away: whoever looks after their things and sees them, or else the admins. Nobody as long as one of them is here. */
export function standIns(ids: string[], contactId: string): string[] {
  if (!ids.length || !ids.every(id => isAway(memberOf(id)!))) return []
  const asked = who({ kind: 'members', ids: db.select({ items: assignLog.items }).from(assignLog).where(and(eq(assignLog.why, 'away'), inArray(assignLog.fromId, ids), isNull(assignLog.undoneAt))).all().flatMap(l => (['contacts', 'tasks', 'appointments'] as const).flatMap(k => (l.items[k] ?? []).flatMap(([, , now]) => now ?? []))) }).filter(id => !hiddenFrom([contactId], eyesOf(memberOf(id)!)))
  return asked.length ? asked : who({ kind: 'admins' })
}
/** Written out, without who left. "Everybody in the team" takes in who is new by itself. Who is paused is still in it, and is passed over. */
export function sharesOf(people: Shares): Share[] {
  const all = team().filter(p => p.status !== 'left' && p.status !== 'leaving')
  // Somebody who may only look could not answer a customer.
  return people === 'everyone' ? all.filter(p => can(p, 'write')).map(p => ({ id: p.id, share: 1 })) : people.filter(s => all.some(p => p.id === s.id))
}
/** Who gets it. Takes the turn of whoever does, so call it in the same transaction as the giving. Null: nobody. `listId` as in the table `turns`. */
export function giveTo(g: Give, listId: string, ids: ContextIds = {}): string | null {
  if (g.kind === 'nobody') return null
  if (g.kind === 'member') return who({ kind: 'members', ids: [g.id] })[0] ?? null
  if (g.kind === 'field') return who(g, ids)[0] ?? null
  const all = new Map(team().map(p => [p.id, p])), people = sharesOf(g.people).filter(s => s.share > 0), paused = (id: string) => all.get(id)!.status === 'paused', off = (id: string) => paused(id) || isAway(all.get(id)!), out = (id: string) => off(id) || !inHours(all.get(id)!)
  // At night nobody is there, and it still goes to whoever is next: somebody new whom nobody has is lost. Somebody on holiday is the last to get it.
  return nextPerson(listId, people, { away: g.skipAway ? [out, off].find(gone => people.some(s => !gone(s.id))) ?? paused : paused })
}
const NOBODY_YET: NewContacts = { to: { kind: 'nobody' }, ownNumber: true }
export const newContacts = () => getSetting<NewContacts>('new_contacts') ?? NOBODY_YET
/**
 * Whose a new contact is that nobody added by hand: somebody wrote, called or booked. `direct`: the teammate whose own number or mailbox they used. Takes a turn when
 * new contacts are shared out, so call it once per contact, in the transaction that adds them. Null: nobody's, also when it is for whoever answers first.
 */
export function personForNew(direct?: string | null, rule = newContacts()): string | null {
  if (alone()) return null
  // Somebody on holiday would not hear of them for days.
  const [own] = rule.ownNumber && direct ? who({ kind: 'members', ids: [direct] }).filter(id => !isAway(memberOf(id)!)) : []
  return own ?? (rule.to.kind === 'first' ? null : giveTo(rule.to, 'new'))
}
/** "me" in a filter is whoever asks. Call it before filters are compared, in SQL or in `matches`. */
export function forMe(filters: ConditionGroup | undefined): ConditionGroup | undefined {
  if (!filters?.conditions.length) return filters
  const own = db.select({ object: customFields.object, key: customFields.key }).from(customFields).where(eq(customFields.type, 'member')).all().map(f => `${f.object}.${f.key}`)
  return withMe(filters, currentActor().by ?? FIRST_ID, own)
}
/** What `who` of a list means, for the column that says whose something is. Undefined: everybody's. */
export function whoseOnly(column: SQLiteColumn, who: string | undefined): SQL | undefined {
  if (!who) return undefined
  const mine = eq(column, currentActor().by ?? FIRST_ID)
  return who === 'none' ? isNull(column) : who === 'both' ? or(mine, isNull(column)) : who === 'me' ? mine : eq(column, who)
}
/** Whether they want to hear of this in this way. */
export const wants = (p: Person, kind: NoticeKind, way: 'crm' | 'email' | 'text') => p.notices[kind]?.[way] ?? (way === 'crm' || (way === 'email' && MAILED.includes(kind)))

// ---- Changing somebody ----

/** What the setting `account` holds of the first person. */
const IN_ACCOUNT = { name: 'ownerName', email: 'ownerEmail', phone: 'ownerPhone', signature: 'emailSignature' } as const
/** The only place that writes to somebody's row. Whether that is allowed is asked before (rights.ts, services/team.ts). */
export function savePerson(id: string, patch: Partial<Omit<Person, 'id' | 'short'>>): Person {
  // An owner agreed to pay for calls to the old one. Otherwise anybody could have every number in the world called.
  let values: Partial<Person> = patch.phone !== undefined && patch.phone !== memberOf(id)?.phone && patch.ringPhone === undefined ? { ...patch, ringPhone: false } : patch
  if (id === FIRST_ID) {
    const inAccount = Object.entries(IN_ACCOUNT).filter(([k]) => patch[k as keyof typeof IN_ACCOUNT] !== undefined)
    if (inAccount.length) setAccount(Object.fromEntries(inAccount.map(([k, name]) => [name, patch[k as keyof typeof IN_ACCOUNT] ?? ''])))
    values = Object.fromEntries(Object.entries(values).filter(([k]) => !(k in IN_ACCOUNT)))
    db.insert(members).values(FIRST).onConflictDoNothing().run()
  }
  if (Object.keys(values).length) db.update(members).set(values).where(eq(members.id, id)).run()
  changed('team', 'me')
  return memberOf(id)!
}
/**
 * The first moment with a second person. What had no person was the first one's: open tasks, coming appointments, and the main mailbox with its calendar, or the
 * others would read the titles in it. Unless the owner says that mailbox is for all (`mainMailbox`). What stood under My profile until now (`own`) stays there. Contacts stay as they are. `mainId` is mainAccount(). Call it in the
 * transaction that adds somebody. Nothing about it stands in the log: nobody did it, and taking it back would leave the first person without a single task.
 */
export function startTeam({ mainMailbox = 'mine', mainId = 'main', own = [] }: { mainMailbox?: 'mine' | 'team'; mainId?: string; own?: string[] } = {}) {
  db.insert(members).values(FIRST).onConflictDoNothing().run()
  db.update(tasks).set({ assignedId: FIRST_ID, updatedAt: sql`${tasks.updatedAt}` }).where(and(isNull(tasks.assignedId), isNull(tasks.completedAt))).run()
  db.update(appointments).set({ assignedId: FIRST_ID, updatedAt: sql`${appointments.updatedAt}` }).where(and(isNull(appointments.assignedId), gte(appointments.endAt, Date.now()))).run()
  db.update(mailboxes).set({ memberId: FIRST_ID }).where(and(isNull(mailboxes.memberId), inArray(mailboxes.id, own))).run()
  db.update(mailboxes).set({ memberId: mainMailbox === 'mine' ? FIRST_ID : null, othersSend: mainMailbox === 'team' }).where(eq(mailboxes.id, mainId)).run()
  changed('team', 'me', 'tasks', 'appointments', 'mailboxes')
}
