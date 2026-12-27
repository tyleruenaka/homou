import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { FIRST_ID, isPhone, phonesIn, readPhone, type Give, type Ring } from '../../shared/team.ts'
import type { PhoneChoice, PhoneTexting, PhoneUse, PhoneUses } from '../../shared/views.ts'
import { agents, aiRuns, calls, db, messages, numbers, workflowVersions, workflows } from '../db/index.ts'
import { changed, currentActor } from '../lib/bus.ts'
import { AppError, notConnected, notFound } from '../lib/errors.ts'
import { formatPhone, normalizePhone } from '../lib/phone.ts'
import { getSetting } from '../lib/settings.ts'
import { myNumbers } from '../providers/index.ts'
import { getState, readyLines, sentTo } from '../providers/twilio-api.ts'
import { hoursSettings } from '../providers/twilio-function.ts'
import { nextDefault } from '../providers/twilio-setup.ts'
import { lineCalls } from './call-list.ts'
import { alone, can, giveTo, hoursLine, inHours, isAdmin, isAway, isHere, memberOf, savePerson, team, type Person } from './members.ts'

/** Which of your numbers a text or a call goes out from. */
type By = 'sms' | 'voice'

/** Whoever texts or calls with their own hands, also by telling Ask AI, for the last argument of the two below. Null: an automation or an agent, which go by the rule from before there was a team, and whoever works alone. */
export function byHand(): Person | null {
  const { actor, runId, by } = currentActor()
  if (!by || alone()) return null
  const agent = actor === 'agent' && !!runId && !!db.select({ id: aiRuns.agentId }).from(aiRuns).where(eq(aiRuns.id, runId)).get()?.id
  return actor === 'me' || (actor === 'agent' && !agent) ? memberOf(by) : null
}
/** Why nothing can go out from it, in plain words. */
function trouble(number: string, by: By, all: PhoneChoice[], me: Person | null = null): string | null {
  const own = all.find(n => n.number === number)
  if (!own) return `${formatPhone(number)} is not one of your numbers any more. Choose another one to ${by === 'sms' ? 'send' : 'call'} from.`
  if (own.problem) return `${own.problem}. Choose another one to ${by === 'sms' ? 'send' : 'call'} from, or take it off your list under Settings, Phone numbers.`
  // It is that person's face on the phone.
  if (me && own.memberId && own.memberId !== me.id && !isAdmin(me)) return `${formatPhone(number)} belongs to ${memberOf(own.memberId)!.name}. Choose another one to ${by === 'sms' ? 'send' : 'call'} from.`
  return own[by] ? null : `${formatPhone(number)} is for ${by === 'sms' ? 'calls' : 'texts'} only. Choose another one to ${by === 'sms' ? 'send' : 'call'} from.`
}
function working(number: string, by: By, all: PhoneChoice[], me: Person | null) {
  const why = trouble(number, by, all, me)
  if (why) throw new AppError(why, { status: 409, code: 'number', data: { number } })
  return number
}

/** The one of these that somebody knows: where they last wrote to or called, or you last picked for them, and else what they last got something from. */
function known(contactId: string, among: string[]): string | undefined {
  if (!among.length) return undefined
  const list = sql.join(among.map(n => sql`${n}`), sql`, `)
  return db.get<{ n: string } | undefined>(sql`select n from (
    select iif(direction = 'in', to_address, from_address) as n, direction = 'in' or source = 'me' as strong, created_at as at, rowid as r from messages where contact_id = ${contactId} and channel = 'sms' and provider = 'twilio'
    union all select iif(direction = 'in', to_number, from_number), 1, started_at, 0 from calls where contact_id = ${contactId}
  ) where n in (${list}) order by strong desc, at desc, r desc limit 1`)?.n
}

/** Whose turn it was last, for each group of numbers that take turns. Looked up once, then counted on. */
const turns = new Map<string, number>()
function nextInTurn(numbers: string[]) {
  const key = numbers.join(), last = turns.get(key) ?? numbers.indexOf(db.select({ n: messages.fromAddress }).from(messages).where(and(eq(messages.channel, 'sms'), eq(messages.direction, 'out'), inArray(messages.fromAddress, numbers))).orderBy(sql`rowid desc`).limit(1).get()?.n ?? '')
  const now = (last + 1) % numbers.length
  turns.set(key, now)
  return numbers[now]
}

/**
 * `wanted`: one number, or several that take turns, where one person always hears from the same one. Left out, it is the number they
 * know, and the default for somebody new. Says why instead of quietly taking another one. `me`: who does it by hand, who has a number of their own and may not use a teammate's.
 */
export function numberFor(contactId: string | null, by: By, wanted?: string[], me: Person | null = null): string {
  const all = myNumbers()
  if (wanted?.length === 1) return working(wanted[0], by, all, me)
  if (wanted?.length) {
    const before = contactId && known(contactId, wanted)
    if (before) return working(before, by, all, me)
    const fine = wanted.filter(n => !trouble(n, by, all, me))
    return fine.length ? nextInTurn(fine) : working(wanted[0], by, all, me)
  }
  const { number, problem } = usualNumber(contactId, by, me)
  if (!number && !problem) throw notConnected('phone')
  if (problem || !number) throw new AppError(problem!, { status: 409, code: 'number', data: { number } })
  return number
}
/**
 * The number somebody is written to or called from when nobody picks another one, and why that would not work. For `me`, who does it by hand,
 * their own number comes first, whichever one the other person knows, and `note` says why it is not that one. After that, and without `me`, it is the one they know, and else
 * the default.
 */
export function usualNumber(contactId: string | null, by: By, me: Person | null = null): { number: string | null; problem: string | null; note?: string } {
  const all = myNumbers(), main = me && numberOf(me.id)
  const own = me ? all.filter(n => n.memberId === me.id).sort((a, b) => Number(b.number === main) - Number(a.number === main)) : [], mine = own.find(n => !troubleWith(n, by))
  if (mine) return { number: mine.number, problem: null }
  // Only one that is better takes the place of somebody's own.
  const rest = all.filter(n => !me || (!n.memberId && (!own.length || !troubleWith(n, by)))), number = (contactId && known(contactId, rest.filter(n => n[by]).map(n => n.number))) || rest[0]?.number || own[0]?.number
  if (!number) return { number: null, problem: all.length ? `Every number belongs to a teammate. Ask an admin for one to ${by === 'sms' ? 'text' : 'call'} from.` : null }
  const note = own.length && number !== own[0].number ? `${troubleWith(own[0], by)}, so this goes out from ${formatPhone(number)}.` : undefined
  return { number, problem: trouble(number, by, all, me), ...(note && { note }) }
}
/** Why somebody's own number has to be passed over right now. */
function troubleWith(n: PhoneChoice, by: By): string | null {
  return n.problem ?? (!n[by] ? `Your number ${formatPhone(n.number)} is for ${by === 'sms' ? 'calls' : 'texts'} only` : by === 'sms' && !textsPass(n.number) ? `Your number ${formatPhone(n.number)} is not registered for texts yet` : null)
}
/** Whether US phone companies let its texts through, as far as this computer knows. */
export function textsPass(number: string): boolean {
  const line = readyLines().find(l => l.number === number), known = line && getSetting<Record<string, PhoneTexting>>('phone_texting')?.[line.sid]
  return !known || known.state === 'registered' || known.state === 'not_needed'
}

// ---- Whose it is, and who rings ----
const rowOf = (number: string) => db.select().from(numbers).where(eq(numbers.number, number)).get()
/** Whose number it is. Null: everybody's. */
export function personOf(number: string | null | undefined): string | null {
  const id = number && rowOf(number)?.memberId
  return id && !alone() ? memberOf(id)?.id ?? null : null
}
/** The same, also while you work alone, for what goes with that person. */
export const holderOf = (number: string) => rowOf(number)?.memberId ?? undefined
export function whoseNumber(number: string): { memberId?: string; ring?: Ring | null } {
  const row = rowOf(number), one = alone(), memberId = one ? row?.memberId === FIRST_ID && FIRST_ID : personOf(number), ring = (!one || phonesIn(row?.ring).length > 0) && row?.ring
  return { ...(memberId && { memberId }), ...(ring && { ring }) }
}
/** The number of a teammate, the main one when there are several. Null: none of their own. */
export function numberOf(memberId: string): string | null {
  const theirs = db.select({ number: numbers.number }).from(numbers).where(eq(numbers.memberId, memberId)).orderBy(numbers.number).all().map(n => n.number), main = memberOf(memberId)?.number
  return main && theirs.includes(main) ? main : theirs[0] ?? null
}
/** Gives a number to somebody or to everybody (null), and says who rings. The first one somebody gets is their main one and stays it. Answers with how it was. */
export function setWhose(number: string, patch: { memberId?: string | null; ring?: Ring | null }): { memberId: string | null; ring: Ring | null } {
  const { memberId: was = null, ring: rang = null } = rowOf(number) ?? {}, memberId = patch.memberId === undefined ? was : patch.memberId
  for (const id of [memberId, ...(patch.ring ?? []).flatMap(g => (g === 'everyone' ? [] : g.filter(x => !isPhone(x))))]) if (id && id !== was && ['left', 'leaving', undefined].includes(memberOf(id)?.status)) throw notFound('Teammate')
  const ring = patch.ring !== undefined ? patch.ring : memberId === was || alone() ? rang : null
  if (memberId && !numberOf(memberId)) savePerson(memberId, { number })
  db.insert(numbers).values({ number, memberId, ring }).onConflictDoUpdate({ target: numbers.number, set: { memberId, ring, updatedAt: Date.now() } }).run()
  changed('connections', 'team', 'me')
  return { memberId: was, ring: rang }
}
/** It is not used here any more. */
export function forgetNumber(number: string) { if (db.delete(numbers).where(eq(numbers.number, number)).run().changes) changed('team', 'me') }

/** Why the CRM cannot ring this phone, or null. */
export function cannotRing(phone: string | null | undefined): string | null {
  const number = normalizePhone(phone)
  return !number || !lineCalls(number) ? 'The CRM can only ring phones in the US and Canada' : readyLines().some(l => l.number === number) ? 'That is a number of the CRM itself. Add the one of your own phone' : null
}
/** Their own phone, when it rings as well. */
export const ownPhoneOf = (p: Person): string | null => (p.ringPhone && !cannotRing(p.phone) ? normalizePhone(p.phone) : null)
/** Where somebody rings, as the script at Twilio reads it: in the CRM, and on their own phone if they want that. */
export const placesOf = (p: Person): string[] => { const own = ownPhoneOf(p); return [p.short, ...(own ? [`p${own.slice(1)}`] : [])] }

const otherPhones = () => db.select({ ring: numbers.ring }).from(numbers).all().flatMap(n => phonesIn(n.ring))
export const ringsOthers = () => otherPhones().length > 0
const WITH_HOURS = 10
export function keptHours(now = Date.now()): Record<string, string> {
  const named = new Set(otherPhones().map(p => readPhone(p).hoursOf)), one = alone()
  return Object.fromEntries(team().flatMap(p => { const hours = (named.has(p.id) || (!one && p.ringInHours && ownPhoneOf(p))) && hoursLine(p, now); return hours ? [[p.short, hours]] : [] }).slice(0, WITH_HOURS))
}
const hoursThere = (now: number) => { const sent = sentTo(getState()); return Object.fromEntries(Object.entries(keptHours(now)).filter(([short, hours]) => sent[hoursSettings(short)] === hours)) }

/** Twilio rings ten browsers and phones at once at most, and a caller does not wait for ever. */
const AT_ONCE = 10, GROUPS = 5
/** In the address: nobody is there right now. */
const NOBODY = 'none'
export function ringPlan(number: string, now = Date.now()): { groups: string[][]; address: string | null } {
  const one = alone(), all = new Map(team().filter(p => p.status === 'active' && can(p, 'calls')).map(p => [p.id, p])), rings = new Set<string>(), there = hoursThere(now), said = rowOf(number)?.ring ?? [[personOf(number) ?? FIRST_ID]]
  const groups = said.map(g => (g === 'everyone' ? [...all.keys()] : g).filter(id => (isPhone(id) ? !cannotRing(readPhone(id).phone) : all.has(id)) && !rings.has(id) && rings.add(id)))
  // None of them has joined yet or takes calls any more. Then it rings where it always did, so nobody calls in vain.
  const nobody = said.every(g => g !== 'everyone' && g.every(isPhone)) ? !rings.size : [...rings].every(isPhone), wanted = nobody ? [[FIRST_ID, ...groups[0]], ...groups.slice(1)] : groups
  const named = new Set([...rings].filter(isPhone).map(id => readPhone(id).phone)), phones = new Set<string>(), plan: { ids: string[]; places: string[] }[] = []
  for (const g of wanted) for (const [i, id] of g.entries()) {
    const other = isPhone(id) ? readPhone(id) : null, p = other ? memberOf(other.hoursOf) : all.get(id) ?? null
    const counts = !!p && (!!other || !one), away = counts && isAway(p, now), timed = counts && (!!other || p.ringInHours), on = !away && (!timed || inHours(p, now)), own = !other && p ? ownPhoneOf(p) : null
    const places = other || !on ? [] : [p?.short ?? '0'], phone = other?.phone ?? (own && !named.has(own) ? own : null), plain = phone && `p${phone.slice(1)}`, place = plain && timed && there[p.short] ? `${plain}h${p.short}` : on && plain
    if (place && !away && !phones.has(plain!) && !phones.has(place)) { phones.add(place); places.push(place) }
    if (!i || plan.at(-1)!.places.length + places.length > AT_ONCE) plan.push({ ids: [], places: [] })
    plan.at(-1)!.places.push(...places)
    if (on && places.length) plan.at(-1)!.ids.push(id)
  }
  const full = plan.filter(g => g.places.length).slice(0, GROUPS), address = full.map(g => g.places.join('_')).join('-') || NOBODY
  return { groups: full.map(g => g.ids).filter(g => g.length), address: address === '0' ? null : address }
}
/** Whether this person's browser rings right away, or gives the contact's own teammate a few seconds first. Only on everybody's number, and only when both ring together. */
export function ringsFirst(line: string | undefined, assignedId: string | null, by: string | null, ringSeconds: number): boolean {
  if (!line || !by || !assignedId || assignedId === by || personOf(line) || ringSeconds < 15) return true
  return !ringPlan(line).groups.find(g => g.includes(by))?.includes(assignedId)
}
/** Somebody of the team calls or texts from their own phone. That is never a new contact. */
export const teammatesPhone = (phone: string | null) => !!phone && !alone() && team().some(p => p.status !== 'left' && normalizePhone(p.phone) === phone)
/** Whom news about the phone itself is for. */
export const owners = () => (alone() ? undefined : team().filter(p => isHere(p) && p.role === 'owner').map(p => p.id))
/** For a step that has numbers of its own: says early when none of them can send. */
export function checkNumbers(wanted: string[] | undefined) {
  const all = myNumbers()
  if (wanted?.length && all.length && wanted.every(n => trouble(n, 'sms', all))) working(wanted[0], 'sms', all, null)
}
/** What an agent was told to send from. */
export function agentNumbers(): string[] | undefined {
  const { actor, runId } = currentActor()
  if (actor !== 'agent' || !runId) return undefined
  return db.select({ scope: agents.scope }).from(aiRuns).innerJoin(agents, eq(agents.id, aiRuns.agentId)).where(eq(aiRuns.id, runId)).get()?.scope.fromNumbers
}

// ---- What a number is used for ----
/** Automations, drafts included, and agents that were told to send from it. */
export function usedBy(number: string): PhoneUse[] {
  // The number is stored on its own, so its quotes tell it apart from one inside a sentence.
  const inside = (value: unknown) => JSON.stringify(value ?? null).includes(`"${number}"`)
  const flows = db.select({ id: workflows.id, name: workflows.name, draft: workflows.draft, live: workflowVersions.graph }).from(workflows).leftJoin(workflowVersions, eq(workflowVersions.id, workflows.versionId)).all().filter(w => inside(w.draft) || inside(w.live))
  const bots = db.select({ id: agents.id, name: agents.name, scope: agents.scope }).from(agents).all().filter(a => a.scope.fromNumbers?.includes(number))
  return [...flows.map(w => ({ kind: 'automation' as const, id: w.id, name: w.name, link: `/workflows/${w.id}` })), ...bots.map(a => ({ kind: 'agent' as const, id: a.id, name: a.name, link: `/agents/${a.id}` }))]
}
export function usesOf(sid: string, number: string): PhoneUses {
  const count = (query: ReturnType<typeof sql>) => db.get<{ n: number }>(query)!.n
  return {
    usedBy: usedBy(number),
    planned: count(sql`select count(*) as n from ${messages} where status = 'scheduled' and channel = 'sms' and from_address = ${number}`),
    people: count(sql`select count(distinct contact_id) as n from (select contact_id from ${messages} where channel = 'sms' and provider = 'twilio' and ${number} in (from_address, to_address) union all select contact_id from ${calls} where ${number} in (from_number, to_number))`),
    nextDefault: nextDefault(sid)?.number ?? null,
  }
}
