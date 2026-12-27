import { and, desc, eq, gt, inArray, notInArray, sql, type SQL } from 'drizzle-orm'
import { matches } from '../../shared/conditions.ts'
import { FIRST_ID, type Give, type Who } from '../../shared/team.ts'
import type { ConditionGroup, Workflow } from '../../shared/types.ts'
import { ANY_VALUE } from '../../shared/workflows.ts'
import { db, hiddenFrom, messages } from '../db/index.ts'
import { currentActor, runAs } from '../lib/bus.ts'
import type { ContextIds } from '../services/context.ts'
import { alone, eyesOf, forMe, giveTo, inHours, isAway, isHere, memberOf, nameOf, sharesOf, team, who as whom } from '../services/members.ts'
import { MANY } from '../services/messages.ts'
import { nextPerson } from '../services/turns.ts'

/** What an automation has to do with teammates: whose it is, whom a step means, and whose turn it is. */

/** Whoever made it. What has nobody is the first person's. */
export const makerOf = (w: Pick<Workflow, 'memberId'>) => w.memberId ?? FIRST_ID
/** For filters with "me" in them, such as those of a saved list. */
export const asMaker = <T>(w: Pick<Workflow, 'memberId'>, fn: () => T): T => runAs({ ...currentActor(), by: makerOf(w) }, fn)
/** Who hears that it stopped, or is through: whoever made it, and the admins. */
export const keepers = (w: Pick<Workflow, 'memberId'>) => [...new Set([makerOf(w), ...whom({ kind: 'admins' })])]
/** "Me" in a condition is whoever made the automation, not whoever set it off. */
export function holds(w: Pick<Workflow, 'memberId'>, ctx: Record<string, any>, group: ConditionGroup | null | undefined, now = Date.now()) {
  const mine = group?.conditions.some(c => [c.value].flat().includes('me'))
  return matches(ctx, mine ? asMaker(w, () => forMe(group!)) : group, now)
}

/** The one person a step is for. Nobody assigned: whoever made the automation, so that it never lies where nobody looks. Null while you work alone. */
export function personFor(w: Pick<Workflow, 'memberId'>, ids: ContextIds, who: Who = { kind: 'assigned' }): string | null {
  if (alone()) return null
  return whom(who, ids)[0] ?? whom({ kind: 'members', ids: [makerOf(w)] })[0] ?? FIRST_ID
}
/** Whose yes a message waits for. */
export const yesOf = (askedId: string | null | undefined) => (askedId && !alone() ? `${nameOf(askedId)} to say yes` : 'your yes')
export const called = (id: string | null) => (alone() ? 'you' : nameOf(id))
/** For what somebody did by hand and everybody reads: "You" while you work alone. */
export const doer = () => (alone() ? 'You' : nameOf(currentActor().by))
/** "Kim Lee, Sam Rivera and Jo Brandt". */
export const names = (ids: string[]) => new Intl.ListFormat('en').format(ids.map(nameOf))
/** Everybody a step means. `told`: of these, who sees the contact. With nobody left it is for the admins, as with any other news. */
export function toldAbout(w: Pick<Workflow, 'memberId'>, ids: ContextIds, who: Who | undefined) {
  const meant = who ? whom(who, ids) : [makerOf(w)]
  return { meant, told: meant.filter(id => { const p = memberOf(id); return !!p && isHere(p) && !(ids.contactId && hiddenFrom([ids.contactId], eyesOf(p))) }) }
}

/**
 * Who gets it, by the step "Assign". It takes their turn, so call it in the same transaction as the giving. `has`: who has it now. The next one is always somebody else.
 * `late`: everybody is away, and it still goes to whoever is next, because a new lead that nobody has is lost.
 */
export function give(to: Give, listId: string, ids: ContextIds, has: string | null): { id: string | null; late?: true } {
  if (to.kind !== 'shared') return { id: giveTo(to, listId, ids) }
  const all = new Map(team().map(p => [p.id, p])), people = sharesOf(to.people), other = people.some(p => p.id !== has)
  // Whoever was only added has never been in here yet. Picked by name they still get their share.
  const out = (id: string) => all.get(id)!.status === 'paused' || (to.people === 'everyone' && all.get(id)!.status === 'invited'), can = (id: string) => !other || id !== has
  const id = nextPerson(listId, people, { away: id => { const p = all.get(id)!; return out(id) || (to.skipAway && (isAway(p) || !inHours(p))) }, can })
  if (id || !to.skipAway) return { id }
  const late = nextPerson(listId, people, { away: out, can })
  return late ? { id: late, late: true } : { id: null }
}

/** What a teammate wrote or whom they called themselves. Nothing that an automation, an agent or a text to many sent counts, also not in somebody's name. */
const byHand = (which: SQL | undefined) => db.select({ id: messages.id, memberId: messages.memberId, channel: messages.channel, subject: messages.subject, body: messages.body, createdAt: messages.createdAt }).from(messages)
  .where(and(eq(messages.direction, 'out'), eq(messages.source, 'me'), notInArray(messages.status, ['failed', 'scheduled', 'queued']), sql`not ${MANY}`, which)).orderBy(desc(messages.createdAt)).limit(1).get()
export const handWritten = (messageId: string | null | undefined) => byHand(and(eq(messages.id, messageId ?? ''), inArray(messages.channel, ['sms', 'email'])))
/** The newest one since then. A call counts as well, unless it has to be a text or an email. */
export const answerSince = (contactId: string, since: number, channel?: string) => byHand(and(eq(messages.contactId, contactId), gt(messages.createdAt, since), channel && channel !== ANY_VALUE ? eq(messages.channel, channel as 'sms') : inArray(messages.channel, ['sms', 'email', 'call'])))
