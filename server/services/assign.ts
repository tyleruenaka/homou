import { and, asc, eq, isNotNull, lte, sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { assignInput } from '../../shared/inputs.ts'
import { FIRST_ID, type AssignedItems, type AssignWhat, type Give, type RowChange } from '../../shared/team.ts'
import { appointments, assignLog, companies, contactFollowers, contacts, db, notifications, opportunities, seesAll, tasks, workflows, workflowVersions } from '../db/index.ts'
import { asCrm, changed, currentActor, emit, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { byHundreds } from '../lib/parts.ts'
import { logMany, notify } from './activity.ts'
import { acting, alone, can, eyesOf, isAdmin, isAway, memberOf, nameOf, noRight, sharesOf, team, who as whom } from './members.ts'

type AssignInput = z.infer<typeof assignInput>
/**
 * `given`: how many each person got, by id. `undoId`: for undoAssign, for 30 days. Null: everything was theirs already. `opened`: teammates who see a contact from now on that they
 * did not see before, because of a deal, a task or a meeting with them, and how many. `gone`: whoever gave it away does not see all of it any more.
 */
export type Assigned = { given: Record<string, number>; undoId: string | null; opened: Record<string, number>; gone: boolean }

const DAY = 86_400_000, MINUTE = 60_000
/** The table behind each kind of thing that has a person. */
export const ASSIGNABLE: readonly AssignWhat[] = ['contacts', 'companies', 'opportunities', 'tasks', 'appointments']
const TABLES = { contacts, companies, opportunities, tasks, appointments }
/** What each of them is about, and whether it is over. */
const ABOUT: Record<AssignWhat, string> = {
  contacts: 'id contactId, null companyId, null opportunityId, 0 over', companies: 'null contactId, id companyId, null opportunityId, 0 over', opportunities: "contact_id contactId, company_id companyId, id opportunityId, status <> 'open' over",
  tasks: 'contact_id contactId, company_id companyId, opportunity_id opportunityId, completed_at is not null over', appointments: `contact_id contactId, null companyId, opportunity_id opportunityId, (end_at < unixepoch() * 1000 or status in ('cancelled', 'invalid')) over`,
}
const WORDS: Record<AssignWhat, [one: string, many: string]> = { contacts: ['', 'contacts'], companies: ['', 'companies'], opportunities: ['the opportunity ', 'opportunities'], tasks: ['the task ', 'tasks'], appointments: ['the meeting ', 'meetings'] }
type Row = { id: string; was: string | null; contactId: string | null; companyId: string | null; opportunityId: string | null; over: 0 | 1 }
/** `now` undefined: it stays with whoever has it. */
export type Item = Row & { what: AssignWhat; now: string | null | undefined; /** It only goes along with its contact. */ along?: true }

/** Whoever has not left. */
const inTeam = () => new Set(team().filter(p => p.status !== 'left' && p.status !== 'leaving').map(p => p.id))
const oneOf = (ids: string[]) => sql`(select value from json_each(${JSON.stringify(ids)}))`
const read = (what: AssignWhat, where: ReturnType<typeof sql>) => db.all<Row>(sql`select id, assigned_id was, ${sql.raw(ABOUT[what])} from ${sql.raw(what)} where ${where}`)
/** In the order asked for, because that decides who gets which when they are shared out. */
function inOrder(what: AssignWhat, ids: string[]) { const found = new Map(read(what, sql`id in ${oneOf(ids)}`).map(r => [r.id, r])); return [...new Set(ids)].flatMap(id => found.get(id) ?? []) }

/** Says for one after the other whose it is. The same as the numbers in PeopleShare: evenly, and what is left over from the top. By hand it takes no turns. */
export function chooser(to: Give): (r: Pick<Row, 'contactId' | 'opportunityId'>) => string | null | undefined {
  if (to.kind === 'nobody') return () => null
  if (to.kind === 'field') return r => whom(to, { contactId: r.contactId, opportunityId: r.opportunityId })[0]
  if (to.kind === 'member') {
    const [id] = whom({ kind: 'members', ids: [to.id] })
    if (!id) throw new AppError('This person is not in your team right now. Pick somebody else.', { status: 404, code: 'not_found' })
    return () => id
  }
  const all = new Map(team().map(p => [p.id, p])), people = sharesOf(to.people).filter(s => { const p = all.get(s.id)!; return s.share > 0 && p.status !== 'paused' && !(to.skipAway && isAway(p)) }), got = people.map(() => 0)
  if (!people.length) throw new AppError('Nobody you picked is here right now. Pick somebody else.')
  return () => { let next = 0; people.forEach((p, i) => { if ((got[i] + 1) / p.share < (got[next] + 1) / people[next].share) next = i }); got[next]++; return people[next].id }
}
function plan({ what, ids, to, also }: AssignInput): Item[] {
  const me = acting(), mayGive = !me || can(me, 'give'), kind = what === 'conversations' ? 'contacts' : what, whose = chooser(to)
  const items: Item[] = inOrder(kind, what === 'conversations' ? db.all<{ id: string }>(sql`select contact_id id from conversations where id in ${oneOf(ids)}`).map(c => c.id) : ids).map(r => ({ ...r, what: kind, now: whose(r) }))
  if (!also || kind !== 'contacts') return items
  const by = new Map(items.map(i => [i.id, i]))
  // The open ones that had the same person. All tasks became the first person's on the day the team began, and the contacts stayed nobody's, so those belong together too.
  const same = (r: Row, c: Item, more: AssignWhat) => r.was === c.was || (more === 'tasks' && c.was === null && r.was === FIRST_ID && mayGive)
  for (const more of ['opportunities', 'tasks'] as const) for (const r of read(more, sql`contact_id in ${oneOf([...by.keys()])}`)) { const c = by.get(r.contactId!)!; if (!r.over && same(r, c, more)) items.push({ ...r, what: more, now: c.now, along: true }) }
  return items
}
/** Everything somebody still has: their contacts and companies, and of the rest what is not over. */
export const theirsOf = (id: string): Item[] => ASSIGNABLE.flatMap(what => read(what, sql`assigned_id = ${id}`).filter(r => !r.over).map(r => ({ ...r, what, now: undefined })))
const count = (items: Item[]) => items.reduce<Record<string, number>>((n, i) => { if (!i.along && i.now) n[i.now] = (n[i.now] ?? 0) + 1; return n }, {})

/**
 * Gives contacts, companies, deals, tasks, meetings or conversations (that is their contact) to one person, to several in turn, or to nobody. The one way anything
 * changes hands, so it is always in `assign_log`, in the timeline and in the bell of whoever got it. An automation that shares out takes the turn itself with `giveTo`
 * and hands over that person, or every new contact would be the first of a new round.
 *
 * It tells of it with `contact.updated` (`fields: ['contact.assigned_id']`), `opportunity.updated` (`fields: ['assignedId']`) and `appointment.updated` (`given: true`), each with
 * `from` and `to`. Unless `automations` is on, at the depth where nothing starts because of it.
 */
export function assign(input: AssignInput): Assigned {
  const items = plan(input), given = count(items), moves = items.filter(i => i.now !== undefined && i.now !== i.was), { eyes, by } = currentActor(), me = eyes && acting()
  // Two people pressed "Take it" at the same moment.
  const taken = input.onlyFree && moves.find(i => !i.along && i.was !== null)
  if (taken) throw new AppError(`${nameOf(taken.was)} has it now`, { status: 409, code: 'taken' })
  // What nobody has, anybody may take. What somebody else has is only for whoever may give things away.
  if (me && !can(me, 'give') && moves.some(i => i.was !== null && i.was !== me.id)) throw noRight('give')
  if (!moves.length) return { given, undoId: null, opened: {}, gone: false }
  const { to } = input, people = [...new Set(moves.flatMap(i => i.now ?? []))], theirs = [...new Set(moves.flatMap(i => (i.what !== 'contacts' && !i.along && i.contactId) || []))]
  return db.transaction(() => {
    const unseen = people.map(id => [id, unseenBy(id, theirs)] as const)
    const undoId = db.insert(assignLog).values({ at: Date.now(), byId: by, why: input.awayId ? 'away' : 'hand', fromId: input.awayId, toId: to.kind === 'member' ? to.id : null, items: asItems(moves) }).returning({ id: assignLog.id }).get().id
    db.delete(assignLog).where(lte(assignLog.at, Date.now() - 30 * DAY)).run()
    hand(moves, undoId, input.automations)
    const opened = Object.fromEntries(unseen.map(([id, before]) => [id, before.length - unseenBy(id, before).length]).filter(([, n]) => n))
    return { given, undoId, opened, gone: !seesAll(moves.map(i => i.id)) }
  })
}
/**
 * All of it at once, when somebody leaves (services/leave.ts, which also says in one sentence who got what). `changes` is what goes along with it. Gives back the line in
 * `assign_log`. Of the meetings nobody hears yet.
 */
export function handOver(items: Item[], fromId: string, toId: string | null, changes: RowChange[]): string {
  const moves = items.filter(i => i.now !== undefined && i.now !== i.was).map(i => ({ ...i, along: true as const }))
  const id = db.insert(assignLog).values({ at: Date.now(), byId: currentActor().by, why: 'leaving', fromId, toId, items: { ...asItems(moves), changes } }).returning({ id: assignLog.id }).get().id
  hand(moves, id, false, true)
  return id
}
const asItems = (moves: Item[]) => Object.fromEntries(ASSIGNABLE.map(w => [w, moves.filter(i => i.what === w).map(i => [i.id, i.was, i.now!])]).filter(([, l]) => l.length)) as AssignedItems
/** The contacts this person does not see, of these. */
function unseenBy(id: string, contactIds: string[]) {
  const eyes = eyesOf(memberOf(id)!)
  if (eyes.sees === 'all' || !contactIds.length) return []
  const seen = new Set(runAs({ ...currentActor(), eyes, looks: true }, () => db.all<{ id: string }>(sql`select id from contacts where id in ${oneOf(contactIds)}`)).map(c => c.id))
  return contactIds.filter(c => !seen.has(c))
}

/** Everything that happens when something changes hands. `quiet`: of the meetings nobody hears yet, see `meetingGiven`. */
function hand(moves: Item[], undoId: string, automations?: boolean, quiet?: boolean) {
  for (const what of ASSIGNABLE) for (const [to, some] of Map.groupBy(moves.filter(i => i.what === what), i => i.now!)) db.update(TABLES[what] as typeof contacts).set({ assignedId: to }).where(sql`id in ${oneOf(some.map(i => i.id))}`).run()
  settle(moves.flatMap(i => i.contactId ?? []))
  logMany(moves.map(i => ({ type: 'assigned', title: `${i.what === 'contacts' || i.what === 'companies' ? '' : `${titleOf(i)}: `}${i.now ? `given to ${nameOf(i.now) || 'you'}` : 'unassigned'}`.replace(/^./, c => c.toUpperCase()), contactId: i.contactId, companyId: i.companyId, opportunityId: i.opportunityId, meta: { assignId: undoId, what: i.what, from: i.was, to: i.now } })))
  for (const [to, some] of Map.groupBy(moves.filter(i => !i.along), i => i.now!)) if (to) tell(to, some)
  const { actor, by, depth } = currentActor()
  runAs({ actor, by, depth: automations ? depth : 99 }, () => {
    for (const i of moves) {
      const link = { contactId: i.contactId, opportunityId: i.opportunityId }, data = { from: i.was, to: i.now }
      if (i.what === 'contacts') emit('contact.updated', { contactId: i.id, data: { ...data, fields: ['contact.assigned_id'] } })
      if (i.what === 'opportunities') emit('opportunity.updated', { ...link, data: { ...data, fields: ['assignedId'] } })
      if (i.what === 'appointments' && !quiet) meetingGiven({ ...link, appointmentId: i.id }, i.was, i.now!)
    }
  })
  changed(...SEEN_IN)
}
export const meetingGiven = (link: { contactId: string | null; opportunityId: string | null; appointmentId: string }, from: string | null, to: string | null) => (from ?? FIRST_ID) !== (to ?? FIRST_ID) && emit('appointment.updated', { ...link, data: { from, to, moved: false, given: true } })
/** What somebody sees goes by their contacts, so everything can look different for them now. */
const SEEN_IN = ['contacts', 'companies', 'opportunities', 'tasks', 'appointments', 'conversations', 'messages', 'calls', 'notes', 'files', 'approvals', 'workflow-runs', 'ai-runs']
/** What it is called. For contacts and companies, their name. */
function titleOf({ what, id }: Pick<Item, 'what' | 'id'>): string {
  if (what === 'contacts') return db.get<{ name: string }>(sql`select coalesce(nullif(trim(first_name || ' ' || last_name), ''), email, phone_text(phone), 'Unnamed') name from contacts where id = ${id}`)?.name ?? ''
  const column = what === 'tasks' || what === 'appointments' ? 'title' : 'name'
  return db.get<{ name: string }>(sql`select ${sql.raw(column)} name from ${sql.raw(what)} where id = ${id}`)?.name ?? ''
}
const OPENS: Record<AssignWhat, string> = { contacts: '/contacts/', companies: '/companies/', opportunities: '/opportunities?deal=', tasks: '/tasks?open=', appointments: '/calendar?appointment=' }
export const adder = () => { const { actor, by, alone: single } = currentActor(); return actor === 'me' || actor === 'agent' ? by ?? (single ? FIRST_ID : null) : null }
/** One line in the bell of whoever got something, however much it is. Also for what is new and theirs from the start. */
export function tell(to: string, things: Pick<Item, 'what' | 'id' | 'contactId'>[]) {
  if (alone()) return
  const [one] = things, by = adder(), { actor } = currentActor()
  // Nobody gave it, somebody wrote or booked by themselves. That is news already.
  if (!by && actor !== 'workflow' && actor !== 'agent') return
  const from = by && nameOf(by), [word, many] = WORDS[one.what]
  const what = things.length > 1 ? `${things.length.toLocaleString('en-US')} ${many}` : `${word}${word ? `"${titleOf(one)}"` : titleOf(one)}`
  notify(from ? `${from} gave you ${what}` : `${what[0].toUpperCase()}${what.slice(1)} ${things.length > 1 ? 'are' : 'is'} yours now`, { to: [to], kind: 'given', about: things.length > 1 ? null : one.contactId, link: things.length > 1 ? OPENS[one.what].replace(/(\/|\?.*)$/, '') : `${OPENS[one.what]}${one.id}` })
}

export function tellNew(ids: string[]) {
  const me = acting()
  if (me) for (const [id, some] of Map.groupBy(db.select({ id: contacts.id, to: contacts.assignedId }).from(contacts).where(sql`${contacts.id} in ${oneOf(ids)}`).all(), c => c.to)) if (id && id !== me.id) tell(id, some.map(c => ({ what: 'contacts', id: c.id, contactId: c.id })))
}
/** What it would mean, for the window: how many each would get, and how many people an automation would start for. Changes nothing. */
export function checkAssign(input: AssignInput): { given: Record<string, number>; automations: { id: string; name: string; people: number }[] } {
  const items = plan(input), people = items.filter(i => i.what === 'contacts' && i.now !== undefined && i.now !== i.was).length
  const starts = (t: { type: string; config: Record<string, any> }) => t.type === 'assigned_changed' || (t.type === 'contact_changed' && (!t.config.fields?.length || t.config.fields.includes('contact.assigned_id')))
  const on = items.some(i => i.what === 'contacts') ? db.select({ id: workflows.id, name: workflows.name, graph: workflowVersions.graph }).from(workflows).innerJoin(workflowVersions, eq(workflowVersions.id, workflows.versionId)).where(eq(workflows.status, 'published')).all() : []
  return { given: count(items), automations: on.filter(w => w.graph.triggers.some(starts)).map(({ id, name }) => ({ id, name, people })) }
}

/** Everything nobody changed since goes back to who had it. What is done or over by now stays with whoever did it. `back`: how many. `quiet`: nobody outside heard of the meetings yet. */
export function undoAssign(id: string, quiet = false): { back: number; left: number } {
  const log = db.select().from(assignLog).where(eq(assignLog.id, id)).get(), me = acting()
  if (!log || log.undoneAt) throw notFound('What was given away')
  if (me && !isAdmin(me) && log.byId !== me.id) throw noRight('admin')
  const here = inTeam()
  if (log.why === 'leaving' && !here.has(log.fromId!)) throw new AppError(`${nameOf(log.fromId)} is not in your team any more. Bring them back under Settings, Team, and all of it goes back too.`, { status: 409 })
  return db.transaction(() => {
    let all = 0
    const moves = ASSIGNABLE.flatMap(what => {
      const items = log.items[what] ?? [], rows = new Map(inOrder(what, items.map(([i]) => i)).map(r => [r.id, r]))
      all += items.length
      return items.flatMap(([i, was, now]): Item[] => { const r = rows.get(i); return r && !r.over && r.was === now && (!was || here.has(was)) ? [{ ...r, what, now: was, along: true }] : [] })
    })
    db.update(assignLog).set({ undoneAt: Date.now() }).where(eq(assignLog.id, id)).run()
    hand(moves, id, false, quiet)
    // Taken back at once, nothing is left of it, neither in the timeline nor in the bell.
    if (log.at > Date.now() - 10 * MINUTE) {
      db.run(sql`delete from activities where type = 'assigned' and json_extract(meta, '$.assignId') = ${id}`)
      db.delete(notifications).where(and(eq(notifications.kind, 'given'), sql`${notifications.createdAt} between ${log.at} and ${log.at + 2_000}`, sql`${notifications.memberId} in ${oneOf(moves.flatMap(i => i.was ?? []))}`)).run()
      changed('notifications')
    }
    return { back: moves.length, left: all - moves.length }
  })
}

// ---- Followers ----

type Why = typeof contactFollowers.$inferSelect['why']
/** These go by themselves once what they were for is over. */
const PASSING: Why[] = ['task', 'deal', 'meeting']
const AFTER = 7 * DAY, MOST = 20
/** Who sees this contact besides its person, and why. `endsAt`: only until then. Whoever sees everybody anyway is only in it when somebody put them there. */
export function followersOf(contactId: string) {
  const person = db.select({ id: contacts.assignedId }).from(contacts).where(eq(contacts.id, contactId)).get()?.id
  return db.select({ id: contactFollowers.memberId, why: contactFollowers.why, endsAt: contactFollowers.endsAt }).from(contactFollowers).where(eq(contactFollowers.contactId, contactId)).orderBy(asc(contactFollowers.createdAt)).all()
    .filter(f => { const p = memberOf(f.id); return p && f.id !== person && !(PASSING.includes(f.why) && eyesOf(p).sees === 'all') })
}
/** Lets people see a contact without giving it to them. Nobody who is on it already gets a second line, and "by hand" is never weakened. */
export function follow(contactId: string, memberIds: string[], why: Why = 'hand'): void {
  const ids = whom({ kind: 'members', ids: memberIds })
  if (!ids.length) return
  db.transaction(() => {
    for (const memberId of ids) db.run(sql`insert into contact_followers (contact_id, member_id, why, created_at) values (${contactId}, ${memberId}, ${why}, ${Date.now()})
      on conflict (member_id, contact_id) do update set ends_at = null, why = iif(${PASSING.includes(why) ? 1 : 0} and why not in ('task', 'deal', 'meeting') or why = 'hand', why, ${why}) where ends_at is not null or why <> ${why}`)
    if (!PASSING.includes(why) && db.select({ id: contactFollowers.memberId }).from(contactFollowers).where(eq(contactFollowers.contactId, contactId)).all().length > MOST) throw new AppError(`Up to ${MOST} people can follow one contact`)
  })
  changed(...SEEN_IN)
}
export function unfollow(contactId: string, memberId: string): void {
  const what = open([contactId]).find(o => o.id === memberId)
  // They could not open what it is about any more.
  if (what && db.select({ id: contacts.assignedId }).from(contacts).where(eq(contacts.id, contactId)).get()?.id !== memberId) throw new AppError(`${nameOf(memberId)} still has ${{ task: 'an open task', deal: 'an open opportunity', meeting: 'a meeting' }[what.why]} with them. Give that to somebody else first.`, { status: 409 })
  db.delete(contactFollowers).where(and(eq(contactFollowers.contactId, contactId), eq(contactFollowers.memberId, memberId))).run()
  changed(...SEEN_IN)
}
/** When a task, a deal or a meeting is new, over, or somebody else's. Whoever has one sees the contact, and whoever only followed because of it sees them for 7 more days. It looks for itself what is still open, so call it whenever one changed. */
export const letFollowersGo = (contacts: string | string[]): void => settle([contacts].flat())

/** Who has something open with these contacts. */
const open = (contactIds: string[]) => { const these = oneOf(contactIds), coming = sql`end_at > ${Date.now()} and status not in ('cancelled', 'invalid') and contact_id in ${these}`; return asCrm(() => db.all<{ contactId: string; id: string; why: 'task' | 'deal' | 'meeting' }>(sql`
  select contact_id contactId, assigned_id id, 'task' why from tasks where completed_at is null and assigned_id is not null and contact_id in ${these}
  union all select contact_id, assigned_id, 'deal' from opportunities where status = 'open' and assigned_id is not null and contact_id in ${these}
  union all select contact_id, assigned_id, 'meeting' from appointments where assigned_id is not null and ${coming}
  union all select contact_id, value, 'meeting' from appointments, json_each(with_ids) where ${coming}`)) }
function settle(contactIds: string[]) {
  const ids = [...new Set(contactIds)]
  if (!ids.length || alone()) return
  const here = inTeam(), key = (contactId: string, id: string) => `${contactId} ${id}`
  const busy = Map.groupBy(open(ids).filter(o => here.has(o.id)), o => key(o.contactId, o.id)), whose = new Map(asCrm(() => db.all<{ id: string; person: string | null }>(sql`select id, assigned_id person from contacts where id in ${oneOf(ids)}`)).map(c => [c.id, c.person]))
  const rows = asCrm(() => db.select().from(contactFollowers).where(sql`${contactFollowers.contactId} in ${oneOf(ids)}`).all()), there = new Set(rows.map(r => key(r.contactId, r.memberId)))
  const fresh = [...busy].filter(([k, [o]]) => !there.has(k) && whose.get(o.contactId) !== o.id).map(([, [o]]) => ({ contactId: o.contactId, memberId: o.id, why: o.why }))
  byHundreds(fresh, some => db.insert(contactFollowers).values(some).run())
  let any = fresh.length
  for (const r of rows) if (PASSING.includes(r.why)) {
    const has = busy.get(key(r.contactId, r.memberId)), why = !has || has.some(o => o.why === r.why) ? r.why : has[0].why, endsAt = has ? null : r.endsAt ?? Date.now() + AFTER
    if (why !== r.why || endsAt !== r.endsAt) any += db.update(contactFollowers).set({ why, endsAt }).where(and(eq(contactFollowers.contactId, r.contactId), eq(contactFollowers.memberId, r.memberId))).run().changes
  }
  if (any) changed(...SEEN_IN)
}
/** Every few minutes, on the computer that does the work: meetings are over by themselves, and whose 7 days are through does not see the contact any more. */
export function endFollowing(now = Date.now()) {
  if (alone()) return
  settle(db.selectDistinct({ id: contactFollowers.contactId }).from(contactFollowers).where(sql`${contactFollowers.endsAt} <= ${now} or (${contactFollowers.why} = 'meeting' and ${contactFollowers.endsAt} is null)`).all().map(f => f.id))
  if (db.delete(contactFollowers).where(and(isNotNull(contactFollowers.endsAt), lte(contactFollowers.endsAt, now))).run().changes) changed(...SEEN_IN)
}
