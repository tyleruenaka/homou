import { setTimeout as later } from 'node:timers'
import type { z } from 'zod'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { isMeetLink, MEET } from '../../shared/booking.ts'
import type { intoWorkspaceInput } from '../../shared/inputs.ts'
import { clashText, firstName, itemsText, namedText } from '../../shared/people.ts'
import { FIRST_ID, isPhone, type AssignWhat, type Has, type LeaveKind, type Leaving, type Ring, type RowChange, type Share, type StillLeaving } from '../../shared/team.ts'
import { aiRuns, appointments, approvals, assignLog, db, mailboxes, messages, sqlite, withDeleted } from '../db/index.ts'
import { teamAddress } from '../lib/address.ts'
import { ai } from '../lib/ai-hooks.ts'
import { asCrm, changed, currentActor, emit, eventsSettled, runAs } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { undoWindow } from '../lib/undo.ts'
import { calendarIdle, stillInCalendar } from '../providers/google-calendar.ts'
import { inAccount, isConnected, state, usesCalendar } from '../providers/google-auth.ts'
import { everyday, mailSender } from '../providers/index.ts'
import { notify } from './activity.ts'
import { ASSIGNABLE, chooser, handOver, meetingGiven, theirsOf, undoAssign, type Item } from './assign.ts'
import { note, UNDO_DAYS } from './audit.ts'
import { bookedTimes, findAppointment, getCalendar, placeWith } from './calendars.ts'
import { readLike } from './conversations.ts'
import { emailTaken, endLinks, hasPassword, isUntold, loginElsewhere, saveLogin, throwOut, vouches, type Known } from './logins.ts'
import { mailboxOf, removeMailbox, updateMailbox } from './mailboxes.ts'
import { alone, isAdmin, isHere, isIn, memberOf, savePerson, sharesOf, team, type Person } from './members.ts'
import { numberOf, usualNumber } from './phone-numbers.ts'
import { addPeople, changePerson, lent, mayChange, mayGive, newLinkFor } from './team.ts'

/**
 * Somebody leaves the team. They are out at once, and in the same moment everything they have is somebody else's, or nothing of it is. Only what needs Google comes after
 * that: moving meetings into another calendar, and then their mailbox (finishLeaving). What they wrote, won and finished stays in their name.
 *
 * All of it can be taken back for 30 days (bringMemberBack). For that every row that is changed is written down, as it was and as it is now, in the line of `assign_log`.
 */

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
/** For so long the button to undo it is there, and nobody outside hears of anything. */
const quiet = () => (undoWindow.ms ? 15_000 : 0)
/** For so long they get back in with the password they had. */
const PASSWORD_KEPT = 10 * MINUTE

// ---- Somebody else in their place ----

const isShare = (x: unknown): x is Share => !!x && typeof x === 'object' && typeof (x as Share).id === 'string' && typeof (x as Share).share === 'number'
/** Percent somebody set still add up to a hundred, and everybody the same stays everybody the same. The place where they met people is not taken over. */
function shareOut(all: Share[], from: string, people: string[]): Share[] {
  const gone = all.find(s => s.id === from), rest = all.filter(s => s !== gone)
  if (!gone) return all
  const next: Share[] = [...rest, ...people.filter(id => !rest.some(s => s.id === id)).map(id => ({ id, share: 0, ...(gone.priority && { priority: gone.priority }) }))]
  if (all.every(s => s.share === 1)) return next.map(s => ({ ...s, share: 1 }))
  const getters = next.filter(s => !people.length || people.includes(s.id)), part = (i: number) => Math.floor(gone.share / getters.length) + (i < gone.share % getters.length ? 1 : 0)
  return next.map(s => (getters.includes(s) ? { ...s, share: s.share + part(getters.indexOf(s)) } : s))
}
/**
 * The same settings with `people` in the place of somebody, wherever they are named: in a list, a share, a condition, "a teammate" of a step. With several people it is shared
 * out. With nobody it goes back to the way without a teammate, and a list or a condition that would be empty keeps the name: empty means anybody, and nothing may start because of it.
 */
export function inPlaceOf(v: any, from: string, people: string[]): any {
  if (v === from) return people[0] ?? null
  if (Array.isArray(v)) {
    if (v.some(isShare)) return shareOut(v, from, people)
    return v.includes(from) ? [...new Set(v.flatMap(x => (x === from ? people : [x])))] : v.map(x => inPlaceOf(x, from, people))
  }
  if (!v || typeof v !== 'object') return v
  if (v.kind === 'member' && v.id === from) {
    if (people.length === 1) return { ...v, id: people[0] }
    if ('otherwise' in v) return people.length ? { kind: 'assigned', otherwise: v.otherwise } : { kind: 'usual' }
    return people.length ? { kind: 'shared', people: people.map(id => ({ id, share: 1 })), skipAway: true } : { kind: 'nobody' }
  }
  if (v.otherwise?.id === from && !people.length) return inPlaceOf({ ...v, otherwise: 'usual' }, from, people)
  const next = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inPlaceOf(x, from, people)])), emptied = Object.keys(v).filter(k => Array.isArray(v[k]) && v[k].length && !next[k].length)
  if (v.kind === 'members' && emptied.length) return { kind: 'admins' }
  if (v.kind === 'shared' && emptied.length) return { kind: 'nobody' }
  return { ...next, ...Object.fromEntries(emptied.map(k => [k, v[k]])) }
}
/** Only when one person takes it. With several or nobody it is everybody's, or the first person's. */
const only = (people: string[]) => (people.length === 1 ? people[0] : null)

// ---- One row after the other ----

type Row = Record<string, any>
/** Also what is deleted: it can still come back, and then it would name them. */
const rows = (sql: string, ...values: unknown[]) => withDeleted(() => sqlite.prepare(sql).all(...values) as Row[])
const HOLDS_JSON = ['ring', 'team', 'conflict_ids', 'with_ids', 'hand_to', 'scope', 'trigger', 'draft', 'settings', 'graph', 'filters', 'wait_for', 'value', 'args', 'custom', 'items']
const written = (v: unknown) => (v && typeof v === 'object' ? JSON.stringify(v) : v ?? null)
const is = (cols: Row) => Object.keys(cols).map(c => `"${c}" is ?`).join(' and ')
/** Makes a row what it is now, or what it was. Only while it still is the other one: what somebody changed since stays. */
function put({ table, key, was, now }: RowChange, back = false): boolean {
  const [from, to] = back ? [now, was] : [was, now], here = Object.values(key), where = `${is(key)}${from && Object.keys(from).length ? ` and ${is(from)}` : ''}`, old = [...here, ...Object.values(from ?? {})]
  if (!to) return sqlite.prepare(`delete from ${table} where ${where}`).run(...old).changes > 0
  if (!from) { const row = { ...key, ...to }; return sqlite.prepare(`insert or ignore into ${table} (${Object.keys(row).map(c => `"${c}"`)}) values (${Object.keys(row).map(() => '?')})`).run(...Object.values(row)).changes > 0 }
  return sqlite.prepare(`update ${table} set ${Object.keys(to).map(c => `"${c}" = ?`)} where ${where}`).run(...Object.values(to), ...old).changes > 0
}
type Move = {
  from: string; name: string; how: Leaving; boxes: string[]
  /** Everything of the five kinds, with whose it is from now on, and that by the id of the thing. */
  items: Item[]; now: Map<string, string | null>
  /** Who gets things of this kind, and whose turn it is. */
  to: (kind: LeaveKind) => string[]; next: (kind: LeaveKind) => string | null
  changes: RowChange[]; meetings: StillLeaving['meetings']; log: string
}
function change(m: Move, c: RowChange) { if (put(c)) m.changes.push(c) }
/** The rows that name them in one of these columns. `next` says what is different then. */
function each(m: Move, table: string, columns: string[], next: (row: Row) => Row, { key = 'id', where = '1', also = [] }: { key?: string; where?: string; also?: string[] } = {}) {
  for (const raw of rows(`select ${[key, ...columns, ...also].join()} from ${table} where (${columns.map(c => `instr(${c}, @id)`).join(' or ')}) and (${where})`, { id: m.from })) {
    const row = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v && HOLDS_JSON.includes(k) ? JSON.parse(v) : v])), to = Object.entries(next(row)).map(([k, v]) => [k, written(v)] as const).filter(([k, v]) => v !== raw[k])
    if (to.length) change(m, { table, key: { [key]: raw[key] }, was: Object.fromEntries(to.map(([k]) => [k, raw[k]])), now: Object.fromEntries(to) })
  }
}
const COMING = () => `end_at > ${Date.now()} and status not in ('cancelled', 'invalid')`
const PASSING = ['task', 'deal', 'meeting']

/**
 * Every place that can name somebody, and how it goes on without them. One that is not in here would still ask, ring or write to somebody who left. tests/net.test.ts goes
 * through all tables and says which one is missing. In this order: whose a contact is comes before whatever goes by that.
 */
export const HOLDS: { places: string[]; move: (m: Move) => void }[] = [
  { places: ['contact_followers.member_id'], move: m => {
    for (const { contact_id, why, ends_at, created_at } of rows('select * from contact_followers where member_id = ?', m.from)) {
      change(m, { table: 'contact_followers', key: { contact_id, member_id: m.from }, was: { why, ends_at, created_at }, now: null })
      // Whoever only saw them because of a task, a deal or a meeting has given that away, and it brings its new person along by itself.
      const to = PASSING.includes(why) ? null : m.next('contacts')
      if (to && (m.now.get(contact_id) ?? sqlite.prepare('select assigned_id from contacts where id = ?').pluck().get(contact_id)) !== to) change(m, { table: 'contact_followers', key: { contact_id, member_id: to }, was: null, now: { why, ends_at: null, created_at: Date.now() } })
    }
  } },
  { places: ['numbers.member_id', 'numbers.ring'], move: m => {
    const to = m.to('numbers'), one = only(to), first = one && !numberOf(one), hours = (ring: Ring): Ring => ring.map(g => (g === 'everyone' ? g : g.map(x => x.replace(`@${m.from}`, `@${one ?? FIRST_ID}`))))
    each(m, 'numbers', ['member_id', 'ring'], ({ member_id, ring: before }) => {
      const theirs = member_id === m.from, ring = before && hours(before), without = (by: string[]) => (inPlaceOf(ring, m.from, by) as Ring).filter(g => g.length)
      const left = ring && without(to), groups = left?.length && left.every((g: Ring[number]) => g !== 'everyone' && g.every(isPhone)) ? without([FIRST_ID]) : left
      // Nobody in particular: then all of them ring who share the rest.
      return { member_id: theirs ? one : member_id, ring: groups ? (groups.length ? groups : null) : theirs && to.length > 1 ? [to.slice(0, 10)] : null }
    }, { key: 'number' })
    if (first) savePerson(one, { number: numberOf(one) })
  } },
  { places: [...ASSIGNABLE.map(w => `${w}.assigned_id`), 'appointments.with_ids'], move: m => {
    // Before the types are changed, because they say where somebody meets people.
    for (const i of m.items) if (i.what === 'appointments') {
      const { calendarId, location } = findAppointment(i.id)!, place = placeWith(getCalendar(calendarId), location, m.from, i.now ?? null)
      if (location === place) continue
      // The link goes with its event. Whoever comes back gets a new one.
      const was = isMeetLink(location) ? MEET : location
      db.update(appointments).set({ location: was }).where(eq(appointments.id, i.id)).run()
      change(m, { table: 'appointments', key: { id: i.id }, was: { location: was }, now: { location: place } })
    }
    m.log = handOver(m.items, m.from, m.how.to.kind === 'member' ? m.how.to.id : null, [])
    m.meetings.push(...m.items.flatMap(i => (i.what === 'appointments' ? [[i.id, true] as [string, boolean]] : [])))
    each(m, 'appointments', ['with_ids'], ({ id, with_ids, assigned_id }) => { m.meetings.push([id, false]); return { with_ids: inPlaceOf(with_ids, m.from, m.to('appointments')).filter((x: string) => x !== assigned_id) } }, { where: COMING(), also: ['assigned_id'] })
    // Whoever has it now is not one of the others in it as well.
    for (const i of m.items) if (i.what === 'appointments' && i.now) { const withIds = findAppointment(i.id)!.withIds; if (withIds.includes(i.now)) change(m, { table: 'appointments', key: { id: i.id }, was: { with_ids: written(withIds) }, now: { with_ids: written(withIds.filter(x => x !== i.now)) } }) }
    for (const i of withDeleted(() => theirsOf(m.from))) change(m, { table: i.what, key: { id: i.id }, was: { assigned_id: m.from }, now: { assigned_id: m.next(i.what) } })
  } },
  { places: ['assign_log.items'], move: m => {
    // They looked after somebody who is away. That still goes back, from whoever has it now.
    each(m, 'assign_log', ['items'], ({ items }) => ({ items: Object.fromEntries(Object.entries(items as Record<string, [string, string | null, string | null][]>).map(([k, all]) => [k, all.map(([id, was, now]) => [id, was, now === m.from && m.now.has(id) ? m.now.get(id)! : now])])) }), { where: `why = 'away' and undone_at is null and from_id <> '${m.from}'` })
  } },
  { places: ['calendars.team'], move: m => {
    const people = m.to('named'), theirs = (id: unknown) => typeof id === 'string' && m.boxes.some(b => id.startsWith(`${b}/`))
    for (const { id, ...raw } of rows('select id, team, conflict_ids, google_calendar_id from calendars')) {
      const team = raw.team && JSON.parse(raw.team), named = team && team.people !== 'everyone' && team.people.some((p: Share) => p.id === m.from), all: Share[] = named ? shareOut(team.people, m.from, people) : [], blocks = raw.conflict_ids && (JSON.parse(raw.conflict_ids) as string[]).filter(c => !theirs(c))
      // Nobody left to meet: the first person. And of their own Google calendars none counts for somebody else.
      const now: Row = { team: !named ? raw.team : all.length ? written({ ...team, people: all, mode: team.mode === 'one' && all.length > 1 ? 'shared' : team.mode }) : null, conflict_ids: blocks?.length ? written(blocks) : null, google_calendar_id: theirs(raw.google_calendar_id) ? null : raw.google_calendar_id }
      const cols = Object.keys(now).filter(c => now[c] !== raw[c])
      if (cols.length) change(m, { table: 'calendars', key: { id }, was: Object.fromEntries(cols.map(c => [c, raw[c]])), now: Object.fromEntries(cols.map(c => [c, now[c]])) })
    }
  } },
  { places: ['workflows.member_id', 'workflows.draft', 'workflows.settings', 'workflow_versions.graph', 'workflow_runs.wait_for'], move: m => {
    const people = m.to('named'), swap = (v: unknown) => inPlaceOf(v, m.from, people)
    // It counts as saved, so whoever has it open is asked before they put the old name back.
    each(m, 'workflows', ['member_id', 'draft', 'settings'], w => ({ member_id: w.member_id === m.from ? only(people) : w.member_id, draft: swap(w.draft), settings: swap(w.settings), ...(JSON.stringify(w.draft).includes(m.from) && { edited_id: currentActor().by, edited_at: Date.now() }) }), { also: ['edited_id', 'edited_at'] })
    each(m, 'workflow_versions', ['graph'], v => ({ graph: swap(v.graph) }), { where: "id in (select version_id from workflows) or id in (select version_id from workflow_runs where status in ('active', 'waiting'))" })
    each(m, 'workflow_runs', ['wait_for'], r => ({ wait_for: swap(r.wait_for) }), { where: "status = 'waiting'" })
  } },
  { places: ['agents.member_id', 'agents.hand_to', 'agents.scope', 'agents.trigger'], move: m => {
    const people = m.to('named'), swap = (v: unknown) => inPlaceOf(v, m.from, people)
    each(m, 'agents', ['member_id', 'hand_to', 'scope', 'trigger'], a => ({ member_id: a.member_id === m.from ? only(people) : a.member_id, hand_to: swap(a.hand_to), scope: swap(a.scope), trigger: swap(a.trigger) }))
  } },
  { places: ['smart_lists.filters'], move: m => each(m, 'smart_lists', ['filters'], l => ({ filters: inPlaceOf(l.filters, m.from, m.to('named')) }), { where: `member_id is not '${m.from}'` }) },
  { places: ['contacts.custom', 'companies.custom', 'opportunities.custom'], move: m => {
    // Own fields of the type Teammate. An id stands nowhere else in there.
    for (const table of ['contacts', 'companies', 'opportunities']) each(m, table, ['custom'], r => { const to = m.next('named'); return { custom: inPlaceOf(r.custom, m.from, to ? [to] : []) } })
  } },
  { places: ['settings.new_contacts', 'settings.widget', 'settings.to_many', 'settings.pipeline_people'], move: m => each(m, 'settings', ['value'], ({ key, value }) => {
    const to = m.to('named'), stopped = key === 'to_many' && m.how.messages === 'stop'
    return { value: stopped ? Object.fromEntries(Object.entries(value as Record<string, Row>).map(([id, b]) => [id, b.by === m.from ? { ...b, by: only(to), state: 'paused', why: `${m.name} left the team` } : b])) : inPlaceOf(value, m.from, to) }
  }, { key: 'key', where: "key in ('new_contacts', 'widget', 'to_many', 'pipeline_people')" }) },
  { places: ['approvals.asked_id', 'approvals.args'], move: m => each(m, 'approvals', ['asked_id', 'args'], a => {
    const args = inPlaceOf(a.args, m.from, m.to('named'))
    if (m.how.mailbox === 'disconnect' && m.boxes.includes(args.mailboxId)) delete args.mailboxId
    // Without anybody it asks everybody who may decide.
    return { asked_id: a.asked_id === m.from ? m.now.get(a.contact_id) ?? only(m.to('contacts')) : a.asked_id, args }
  }, { where: "status = 'pending'", also: ['contact_id'] }) },
  { places: ['ai_runs.waiting'], move: m => {
    // An agent they started by hand waits for a yes. It goes on for whoever has the contact now. Their own chats with AI are nobody else's, and end.
    for (const { id, contact_id } of rows("select id, contact_id from ai_runs where member_id = ? and agent_id is not null and status = 'needs_approval'", m.from)) {
      const to = m.now.get(contact_id) ?? only(m.to('contacts')), theirs = (v: unknown) => (v === m.from ? to : v)
      change(m, { table: 'ai_runs', key: { id }, was: { member_id: m.from }, now: { member_id: to } })
      each(m, 'settings', ['value'], ({ value }) => ({ value: { ...value, by: theirs(value.by), ...(value.who && { who: theirs(value.who) ?? undefined }) } }), { key: 'key', where: `key = 'ai_held:${id}'` })
    }
  } },
  { places: ['messages.scheduled'], move: planned },
  // Whoever left has no turn. Back again they start where the others are.
  { places: ['turns.member_id'], move: m => { sqlite.prepare('delete from turns where member_id = ?').run(m.from) } },
  // Last of all, see finishLeaving.
  { places: ['mailboxes.member_id'], move: () => {} },
]
/** Planned messages go out from whoever has the contact now, or stay in the conversation as not sent. One that may have gone out already never changes its mailbox. */
function planned(m: Move) {
  const all = withDeleted(() => db.select().from(messages).where(and(eq(messages.status, 'scheduled'), sql`(${messages.memberId} = ${m.from} or (${m.how.mailbox} = 'disconnect' and ${messages.mailboxId} in (select value from json_each(${JSON.stringify(m.boxes)}))))`)).all()), assigned = sqlite.prepare('select assigned_id from contacts where id = ?').pluck()
  const works = (id: string | undefined) => (id && !m.boxes.includes(id) && mailSender(id).connected() ? id : undefined), boxFor = (p: string | null) => works(p ? mailboxOf(p)?.id : undefined) ?? (m.how.mailbox === 'disconnect' ? works(everyday()) : undefined)
  for (const x of all) {
    const theirs = x.memberId === m.from, many = x.runId?.startsWith('many:'), to = !theirs ? x.memberId : m.now.get(x.contactId) ?? only(m.to('contacts')) ?? (assigned.get(x.contactId) as string | null), now: Row = { member_id: to }
    if (theirs && m.how.messages === 'stop' && !many) { change(m, { table: 'messages', key: { id: x.id }, was: { status: 'scheduled', error: x.error, member_id: x.memberId }, now: { status: 'failed', error: `${m.name} left the team before this went out.`, member_id: to } }); continue }
    if (x.channel === 'email' && x.provider !== 'practice' && !x.rfcMessageId) { const box = boxFor(to); if (box) Object.assign(now, { mailbox_id: box === 'main' ? null : box, from_address: mailSender(box).from() }) }
    // The number moved along with everything else, or it is everybody's. Else it takes one of whoever sends it.
    const owner = x.channel === 'sms' && x.provider === 'twilio' && x.fromAddress ? sqlite.prepare('select member_id from numbers where number = ?').pluck().get(x.fromAddress) as string | null | undefined : null
    if (owner && owner !== to) now.from_address = usualNumber(x.contactId, 'sms', memberOf(to)).number ?? x.fromAddress
    const was: Row = { status: 'scheduled', member_id: x.memberId, mailbox_id: x.mailboxId, from_address: x.fromAddress }, cols = Object.keys(now).filter(c => now[c] !== was[c])
    if (cols.length) change(m, { table: 'messages', key: { id: x.id }, was: Object.fromEntries(['status', ...cols].map(c => [c, was[c]])), now: { status: 'scheduled', ...Object.fromEntries(cols.map(c => [c, now[c]])) } })
  }
}

// ---- Leaving ----

/** What somebody has, counted for the window before they leave. */
export function has(id: string): Has {
  const n = (sql: string) => sqlite.prepare(`select count(*) from ${sql}`).pluck().get({ id }) as number, count = (what: AssignWhat, more = '1') => n(`${what} where assigned_id = @id and ${more}`)
  return asCrm(() => ({
    contacts: count('contacts'), companies: count('companies'), opportunities: count('opportunities', "status = 'open'"), tasks: count('tasks', 'completed_at is null'), appointments: n(`appointments where (assigned_id = @id or instr(with_ids, @id)) and ${COMING()}`),
    waiting: n("approvals where asked_id = @id and status = 'pending'"), messages: n("messages where member_id = @id and status = 'scheduled'"), numbers: n('numbers where member_id = @id or instr(ring, @id)'), mailboxes: n('mailboxes where member_id = @id'),
    automations: n('workflows w where member_id = @id or instr(draft, @id) or instr(settings, @id) or exists (select 1 from workflow_versions v where v.id = w.version_id and instr(v.graph, @id))'),
    agents: n('agents where member_id = @id or instr(hand_to, @id) or instr(scope, @id) or instr("trigger", @id)'), calendars: n('calendars where instr(team, @id)'),
  }))
}
const boxesOf = (id: string) => db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.memberId, id)).all().map(b => b.id)

/** Signed out at once, and everything they have is somebody else's. What takes longer is done by finishLeaving. `clashes`: meetings at a time when whoever has them now has another one. */
export function leave(id: string, how: Leaving, by: Person): { clashes: number } {
  const { them } = mayChange(id, by)
  if (id === FIRST_ID || id === by.id) throw new AppError(id === by.id ? 'You cannot remove yourself. Ask another owner.' : `${them.name || 'The first person'} started this CRM and stays in it`, { status: 403, code: 'no_right' })
  const had = { ...has(id), numbers: rows('select number from numbers where member_id = ?', id).length }, kinds = [...ASSIGNABLE, 'numbers', 'named'] as LeaveKind[], first = firstName(them.name), now = Date.now()
  const clashes = db.transaction(() => {
    throwOut(id)
    endLinks(id)
    savePerson(id, { status: 'leaving', leftAt: now })
    const giveOf = (k: LeaveKind) => how.split?.[k] ?? how.to
    for (const g of kinds.map(giveOf)) if (g.kind === 'field') throw new AppError('Choose a teammate')
    // A kind of its own takes its own turns. All others count together.
    const all = chooser(how.to), own = Object.fromEntries(kinds.flatMap(k => (how.split?.[k] ? [[k, chooser(how.split[k])]] : []))) as Partial<Record<LeaveKind, typeof all>>, NOBODY = { contactId: null, opportunityId: null }
    const m: Move = {
      from: id, name: them.name, how, boxes: boxesOf(id), items: theirsOf(id), now: new Map(), changes: [], meetings: [], log: '',
      to: k => { const g = giveOf(k); return g.kind === 'member' ? [g.id] : g.kind === 'shared' ? sharesOf(g.people).filter(s => s.share > 0 && isHere(memberOf(s.id)!)).map(s => s.id) : [] },
      next: k => (own[k] ?? all)(NOBODY) ?? null,
    }
    for (const i of m.items) {
      // A deal, a task and a meeting go along with their contact, or two people would work on one customer.
      i.now = own[i.what] ? own[i.what]!(i) : i.what !== 'contacts' && i.contactId && m.now.has(i.contactId) ? m.now.get(i.contactId) : all(i)
      m.now.set(i.id, i.now ?? null)
    }
    for (const h of HOLDS) h.move(m)
    for (const [to, some] of Map.groupBy(m.items.filter(i => i.what === 'contacts'), i => i.now ?? null)) if (to) readLike(id, to, some.map(i => i.id))
    db.update(assignLog).set({ items: { ...db.select().from(assignLog).where(eq(assignLog.id, m.log)).get()!.items, changes: m.changes } }).where(eq(assignLog.id, m.log)).run()
    savePerson(id, { leaving: { meetings: m.meetings, boxes: m.boxes, mailbox: how.mailbox, boxTo: only(m.to('contacts')), log: m.log, by: by.id } })
    note('left', { about: id, detail: { name: them.name } })
    const clash = new Set(m.items.filter(i => { const a = i.what === 'appointments' && i.now && findAppointment(i.id); return a && bookedTimes(a.startAt, a.endAt, a.id).some(b => b.who.includes(i.now!)) }))
    // Everybody hears once what is theirs now, however much it is.
    for (const p of new Set([...kinds.flatMap(m.to), ...m.items.flatMap(i => i.now ?? [])])) {
      const got = (k: AssignWhat) => m.items.filter(i => i.what === k && i.now === p).length, mine = (k: LeaveKind) => only(m.to(k)) === p
      const body = [itemsText(Object.fromEntries(ASSIGNABLE.map(k => [k, got(k)]))), mine('numbers') && had.numbers && `${had.numbers} phone number${had.numbers === 1 ? '' : 's'}`, mine('named') && namedText(had), clashText(m.items.filter(i => clash.has(i) && i.now === p).length, 'you have')].filter(Boolean).join('. ')
      if (body) notify(`${them.name} left the team. What ${first} had is yours now`, { to: [p], kind: 'given', body, link: '/contacts?who=me' })
    }
    const free = m.items.filter(i => i.what === 'appointments' && !i.now).length
    if (free) notify(`${free === 1 ? 'A meeting' : `${free} meetings`} of ${them.name} ${free === 1 ? 'has' : 'have'} nobody now`, { to: [FIRST_ID], kind: 'meeting', body: `${them.name} left the team. Give ${free === 1 ? 'it' : 'them'} to somebody. Until then you are the one who is reminded.`, link: '/calendar' })
    return clash.size
  })
  // Their own questions to AI, and what it still wanted to know from them, end here.
  asCrm(() => {
    for (const r of db.select({ id: aiRuns.id }).from(aiRuns).where(and(eq(aiRuns.memberId, id), inArray(aiRuns.status, ['running', 'needs_approval']))).all()) {
      for (const a of db.select({ id: approvals.id }).from(approvals).where(and(eq(approvals.runId, r.id), eq(approvals.status, 'pending'))).all()) ai.withdraw(a.id, `${them.name} left the team`)
      ai.stopRun(r.id)
    }
  })
  changed('team', 'me', ...EVERYWHERE)
  if (duty.mine()) later(() => { void finishLeaving().catch(err => console.error('[whoever left the team]', err)) }, quiet() + 50).unref()
  return { clashes }
}
const EVERYWHERE = ['contacts', 'companies', 'opportunities', 'tasks', 'appointments', 'calendars', 'conversations', 'messages', 'workflows', 'agents', 'approvals', 'lists', 'settings', 'connections', 'mailboxes']

let going: Promise<void> | null = null
/** What is still open for whoever left: telling Google about the meetings, then the mailboxes, then the password. Every minute, on the computer that does the work, and safe to repeat. */
export const finishLeaving = (now = Date.now()): Promise<void> => (going ??= finish(now).finally(() => { going = null }))
async function finish(now: number) {
  if (alone()) return
  for (const { id, name, status, leaving, leftAt, awayUntil } of team()) {
    // Their time away is over. Whoever gave their things to others hears once that they can go back.
    if (awayUntil && awayUntil <= now) {
      savePerson(id, { awayUntil: null })
      const by = lent(id).map(l => l.by ?? FIRST_ID)
      if (by.length && isHere({ status })) notify(`${firstName(name)} is back`, { to: by, kind: 'given', body: 'Some of what you gave to others meanwhile is still with them. Give it back with one click.', link: `/settings/team?person=${id}` })
    }
    if (status !== 'left' && status !== 'leaving') continue
    if (hasPassword(id) && (leftAt ?? 0) <= now - PASSWORD_KEPT && !isUntold(id)) throwOut(id, true)
    if (status !== 'leaving' || !leaving || (leftAt ?? 0) > now - quiet()) continue
    // Somebody may have brought them back meanwhile.
    const gone = () => memberOf(id)?.status === 'leaving', did = { actor: 'me' as const, by: leaving.by, depth: 99 }
    if (leaving.meetings.length) {
      for (const [meeting, given] of leaving.meetings) {
        const a = findAppointment(meeting)
        if (a) runAs(did, () => (given ? meetingGiven({ contactId: a.contactId, opportunityId: a.opportunityId, appointmentId: a.id }, id, a.assignedId) : tellGoogle(a.id)))
      }
      await eventsSettled()
      await calendarIdle()
      if (gone()) savePerson(id, { leaving: { ...leaving, meetings: [] } })
    }
    let boxes = leaving.boxes
    for (const box of leaving.boxes) {
      if (!gone()) break
      const left = stillInCalendar(box), stuck = !inAccount(box, isConnected) || !!inAccount(box, state).problem, sending = !!db.select({ id: messages.id }).from(messages).where(and(eq(messages.mailboxId, box), inArray(messages.status, ['sending', 'queued']))).get()
      if ((left || sending) && !stuck) continue
      const email = db.select({ email: mailboxes.email }).from(mailboxes).where(eq(mailboxes.id, box)).get()?.email
      if (email && left) notify(`${left === 1 ? 'A meeting is' : `${left} meetings are`} still in the Google calendar of ${email} as well`, { body: `Google does not let the CRM in there any more. ${left === 1 ? 'It is' : 'They are'} with somebody else already, so take ${left === 1 ? 'it' : 'them'} out of that calendar.`, link: '/calendar' })
      if (email) await runAs(did, () => passOn(box, leaving))
      boxes = boxes.filter(b => b !== box)
      if (gone()) savePerson(id, { leaving: { ...leaving, meetings: [], boxes } })
    }
    if (!boxes.length && gone()) savePerson(id, { status: 'left', leaving: null })
  }
}
/** Somebody else is in this meeting, whoever has it. */
function tellGoogle(id: string) { const a = findAppointment(id); if (a) emit('appointment.updated', { contactId: a.contactId, opportunityId: a.opportunityId, appointmentId: id, data: { moved: false } }) }
/** Their mailbox stays connected for somebody else, without their name on it and without their calendar, or its connection ends. */
async function passOn(box: string, { mailbox, boxTo, log }: StillLeaving) {
  if (mailbox === 'disconnect') return removeMailbox(box, false)
  const row = sqlite.prepare('select member_id, name, signature from mailboxes where id = ?').get(box) as Row, calendar = inAccount(box, usesCalendar)
  const done: RowChange = { table: 'mailboxes', key: { id: box }, was: row, now: { member_id: isHere(memberOf(boxTo) ?? { status: 'left' }) ? boxTo : null, name: '', signature: null } }
  if (!put(done)) return
  if (calendar) updateMailbox(box, { syncCalendar: false })
  const line = db.select().from(assignLog).where(eq(assignLog.id, log)).get()
  if (line) db.update(assignLog).set({ items: { ...line.items, changes: [...line.items.changes ?? [], done, ...(calendar ? [{ table: CALENDAR, key: { id: box }, was: {}, now: {} }] : [])] } }).where(eq(assignLog.id, log)).run()
  changed('mailboxes', 'calendars')
}
/** Not a table: the calendar of this mailbox was on. */
const CALENDAR = 'calendar of'

/** In the team again, and what nobody changed since is theirs again, for 30 days. `link`: they need a new one to sign in, because their password is gone. */
export function bringMemberBack(id: string, by: Person, elsewhere: Known | null = null, sure = false): { back: number; left: number; link: boolean } {
  const { them } = mayChange(id, by, true), calendars: string[] = []
  const line = db.select().from(assignLog).where(and(eq(assignLog.why, 'leaving'), eq(assignLog.fromId, id), sql`${assignLog.undoneAt} is null and ${assignLog.at} > ${Date.now() - UNDO_DAYS * DAY}`)).orderBy(sql`${assignLog.at} desc`).limit(1).get()
  const done = db.transaction(() => {
    const same = elsewhere && (sure || (elsewhere.login.passwordAt ?? Infinity) <= (them.leftAt ?? 0)) ? elsewhere : null
    if (same) saveLogin(id, same.login); else if (elsewhere) throwOut(id, true)
    const link = !hasPassword(id)
    savePerson(id, { status: link ? 'invited' : 'active', leftAt: null, leaving: null, ...(elsewhere && !same && { joinedAt: null }), ...(same?.email && !emailTaken(same.email, id) && { email: same.email }) })
    note('back', { about: id, detail: { name: them.name } })
    if (!line) return { back: 0, left: 0, link }
    let left = 0
    for (const c of (line.items.changes ?? []).toReversed()) { if (c.table === CALENDAR) calendars.push(c.key.id); else if (!put(c, true)) left++ }
    const r = undoAssign(line.id, !!them.leaving?.meetings.length)
    return { back: r.back + (line.items.changes?.length ?? 0) - left, left: r.left + left, link }
  })
  for (const box of calendars) if (boxesOf(id).includes(box)) updateMailbox(box, { syncCalendar: true })
  // They are one of the others in a meeting again. Google has not heard of that yet, unless it never heard that they were out of it.
  if (!them.leaving?.meetings.length) runAs({ ...currentActor(), depth: 99 }, () => { for (const c of line?.items.changes ?? []) if (c.table === 'appointments' && c.now && 'with_ids' in c.now) tellGoogle(c.key.id) })
  changed('team', 'me', ...EVERYWHERE)
  return done
}

type Joining = Pick<z.infer<typeof intoWorkspaceInput>, 'role' | 'sees' | 'rights'> & { id: string; by: string }
export function addFromElsewhere({ id, by, ...standing }: Joining): Promise<{ link: string | null }> {
  const me = memberOf(by), them = memberOf(id)
  if (me?.status !== 'active' || !isAdmin(me)) throw notFound('Workspace')
  if (them && isIn(them)) throw new AppError(`${them.name} is in that workspace already`, { status: 409, code: 'duplicate' })
  return runAs({ actor: 'me', by, depth: 0 }, async () => {
    if (them) {
      mayGive(me, standing)
      const { link } = bringMemberBack(id, me, await loginElsewhere(id), await vouches(by, id))
      await changePerson(id, standing, me)
      return { link: link && teamAddress() ? (await newLinkFor(id, me)).link : null }
    }
    const { added: [one] } = await addPeople({ people: [{ id }], ...standing }, me)
    if (!one) throw new AppError('Somebody else in that workspace has this email address already', { status: 409, code: 'duplicate' })
    return { link: one.link }
  })
}
