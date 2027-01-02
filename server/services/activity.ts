import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import { FIRST_ID, type NoticeKind, type Who } from '../../shared/team.ts'
import type { Activity } from '../../shared/types.ts'
import { activities, aiRuns, db, hiddenFrom, notifications } from '../db/index.ts'
import { changed, currentActor } from '../lib/bus.ts'
import { byHundreds } from '../lib/parts.ts'
import { alone, eyesOf, firstPerson, isAdmin, isHere, memberOf, team, wants, type Person, who as whom } from './members.ts'

type Entry = Pick<Activity, 'type' | 'title'> & Partial<Pick<Activity, 'contactId' | 'companyId' | 'opportunityId' | 'meta' | 'createdAt'>>
/** Adds a line to the timeline, credited to whoever is acting right now, and to the teammate behind it. */
export function logActivity(entry: Entry) {
  const { actor, by, runId } = currentActor(), agentId = actor === 'agent' && runId && db.select({ id: aiRuns.agentId }).from(aiRuns).where(eq(aiRuns.id, runId)).get()?.id
  const row = db.insert(activities).values({ actor, memberId: by, ...entry, ...(agentId ? { meta: { ...entry.meta, agentId } } : {}) }).returning({ id: activities.id }).get()
  changed('activities', 'dashboard')
  return row
}

const QUICK = 5 * 60_000
/** What is different between two versions of a record, on one line. Several quick changes by the same hand share it, and what ends up as it was is no change. */
export function logChanges(entry: Entry, was: Record<string, unknown>, now: Record<string, unknown>) {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const fresh = Object.fromEntries([...new Set([...Object.keys(was), ...Object.keys(now)])].filter(k => !same(was[k], now[k])).map(k => [k, { from: was[k] ?? null, to: now[k] ?? null }]))
  if (!Object.keys(fresh).length) return
  const { id } = logActivity({ ...entry, meta: { changes: fresh } }), line = db.select().from(activities).where(eq(activities.id, id)).get()!
  const on = entry.opportunityId ? eq(activities.opportunityId, entry.opportunityId) : entry.contactId ? eq(activities.contactId, entry.contactId) : eq(activities.companyId, entry.companyId!)
  const before = db.select().from(activities).where(and(sql`+${activities.type} = ${entry.type}`, gt(activities.createdAt, Date.now() - QUICK), eq(activities.actor, line.actor), sql`${activities.memberId} is ${line.memberId}`, sql`${activities.id} <> ${id}`, on)).orderBy(desc(activities.createdAt)).limit(1).get()
  if (!before || before.meta.agentId !== line.meta.agentId) return
  const all = { ...before.meta.changes as typeof fresh }
  for (const [k, c] of Object.entries(fresh)) all[k] = { from: all[k] ? all[k].from : c.from, to: c.to }
  const changes = Object.fromEntries(Object.entries(all).filter(([, c]) => !same(c.from, c.to)))
  db.delete(activities).where(eq(activities.id, before.id)).run()
  if (Object.keys(changes).length) db.update(activities).set({ meta: { ...line.meta, changes } }).where(eq(activities.id, id)).run()
  else db.delete(activities).where(eq(activities.id, id)).run()
}

/** The same for thousands of people at once. */
export function logMany(entries: Entry[]) {
  const { actor, by } = currentActor()
  byHundreds(entries, some => db.insert(activities).values(some.map(e => ({ actor, memberId: by, ...e }))).run())
  if (entries.length) changed('activities', 'dashboard')
}

/** Deleting something also takes its lines out of the timeline: they would show what was removed, or link to nothing. */
export function forgetActivity(types: string[], key: 'noteId' | 'appointmentId' | 'messageId', id: string) {
  db.delete(activities).where(and(inArray(activities.type, types), sql`json_extract(${activities.meta}, ${`$.${key}`}) = ${id}`)).run()
  changed('activities')
}

/** What can come in by the dozen, such as everything that happened during a night asleep. Past a few, one line stands for all of them. */
const GROUPS = {
  messages: { say: (n: number) => `${n} people wrote to you`, link: '/conversations?view=unread' },
  answers: { say: (n: number) => `${n} good replies to your emails`, link: '/conversations?view=all&channel=campaign' },
  sign_ups: { say: (n: number) => `${n} people signed up for texts`, link: '/contacts' },
  bookings: { say: (n: number) => `${n} changes to your bookings`, link: '/calendar' },
  calls: { say: (n: number) => `${n} missed calls`, link: '/conversations?view=all&channel=call' },
  forms: { say: (n: number) => `${n} answers to your forms`, link: '/forms' },
  sign_in: { say: (n: number) => `${n} accounts need you to sign in again`, link: '/workflows?tab=mailboxes' },
}
type GroupName = keyof typeof GROUPS
const TOGETHER = 10 * 60_000, FEW = 3
/** The unread lines of a group, by what they are about. `all` is the one line that took their place. */
type Lately = { at: number; lines: Map<string, { id: string; who: string }>; all: string | null }
/** Everybody has a bell of their own. The key is the person, a space and the group. */
const lately = new Map<string, Lately>()
const unread = (id: string | null) => !!id && !!db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.id, id), isNull(notifications.readAt))).get()
function recent(group: GroupName, memberId: string | null): Lately {
  const key = `${memberId ?? FIRST_ID} ${group}`, g = lately.get(key), now = Date.now()
  if (g && Math.abs(now - g.at) < TOGETHER && (!g.all || unread(g.all))) { if (!g.all) for (const [link, { id }] of g.lines) if (!unread(id)) g.lines.delete(link); return g }
  const fresh: Lately = { at: now, lines: new Map(), all: null }
  lately.set(key, fresh)
  return fresh
}
const everyone = (names: string[]) => { const known = [...new Set(names.filter(Boolean))]; return known.length > 4 ? `${known.slice(0, 3).join(', ')} and ${known.length - 3} more` : known.join(', ') }
const summed = (group: GroupName, g: Lately) => ({ title: GROUPS[group].say(g.lines.size), body: everyone([...g.lines.values()].map(l => l.who)), createdAt: Date.now() })
type Notice = {
  body?: string; link?: string
  /** The same thing about the same record is one line, and many of them become one. `who` is named in that one. */
  group?: GroupName; who?: string
  /** Whom it is for. Left out: owners and admins. */
  to?: Who | string[]
  /** Everybody chooses by kind what also comes by email or text. Left out is `trouble`: something the CRM needs a person for. */
  kind?: NoticeKind
  /** The contact it is about. Whoever does not see that one hears nothing. It also says who "the assigned person" is. */
  about?: string | null
  /** False: only under the bell, whatever they chose for this kind. For an automation that was told so. */
  mail?: false
}
/** What somebody did does not come back to them as news. That it went wrong, or that they are asked something, does. */
const NOT_OWN: NoticeKind[] = ['given', 'message', 'call', 'form', 'task', 'meeting', 'soon', 'mention']
/** One line in the bell of everybody it is for. Alone it is one line, as always. */
export function notify(title: string, { to, kind = 'trouble', about, mail, ...opts }: Notice = {}) {
  const tell = (p: Person, memberId: string | null) => add(memberId, title, { ...opts, kind, mail: mail !== false && wants(p, kind, 'email') ? 'due' : null, ...(!wants(p, kind, 'crm') && { readAt: Date.now() }) })
  if (alone()) tell(firstPerson(), null)
  else {
    const { actor, by } = currentActor(), meant = !to ? null : Array.isArray(to) ? whom({ kind: 'members', ids: to }) : whom(to, { contactId: about })
    // With nobody there to hear it, whoever looks after the team does.
    const all = team().filter(p => isHere(p) && (meant?.length ? meant.includes(p.id) : isAdmin(p)))
    for (const p of all) if (!(actor === 'me' && by === p.id && NOT_OWN.includes(kind)) && (!about || !hiddenFrom([about], eyesOf(p)))) tell(p, p.id)
  }
  changed('notifications')
}
function add(memberId: string | null, title: string, { group, who = '', ...opts }: Omit<Notice, 'to' | 'about' | 'mail'> & { mail?: 'due' | null; readAt?: number }) {
  const put = (values: typeof notifications.$inferInsert) => db.insert(notifications).values({ memberId, ...values }).returning({ id: notifications.id }).get().id
  if (!group || !opts.link) return void put({ title, ...opts })
  // Booked and then moved are two pieces of news, and accounts share a link. Two texts from the same person are one.
  const g = recent(group, memberId), key = group === 'bookings' || group === 'sign_in' ? `${opts.link} ${title}` : opts.link, before = g.lines.get(key)
  g.at = Date.now()
  if (g.all) { g.lines.set(key, { id: '', who }); db.update(notifications).set(summed(group, g)).where(eq(notifications.id, g.all)).run() }
  else if (before) db.update(notifications).set({ title, body: opts.body ?? null, createdAt: g.at }).where(eq(notifications.id, before.id)).run()
  else if (g.lines.size < FEW) g.lines.set(key, { id: put({ title, ...opts }), who })
  else {
    db.delete(notifications).where(inArray(notifications.id, [...g.lines.values()].map(l => l.id))).run()
    g.lines.set(key, { id: '', who })
    g.all = put({ ...summed(group, g), link: GROUPS[group].link, kind: opts.kind, mail: opts.mail })
  }
}
/** Takes a line out of its group in every bell, because there is something better to say about it. Returns what it said, or null when there was none. */
export function takeBack(group: GroupName, link: string): { body: string | null } | null {
  let said: { body: string | null } | null = null
  for (const key of [...lately.keys()].filter(k => k.endsWith(` ${group}`))) said = takeOut(group, link, key.split(' ')[0]) ?? said
  return said
}
function takeOut(group: GroupName, link: string, memberId: string): { body: string | null } | null {
  const g = recent(group, memberId), line = g.lines.get(link)
  if (!line) return null
  g.lines.delete(link)
  if (!g.all) return db.delete(notifications).where(eq(notifications.id, line.id)).returning({ body: notifications.body }).get() ?? null
  if (g.lines.size) db.update(notifications).set(summed(group, g)).where(eq(notifications.id, g.all)).run()
  else { db.delete(notifications).where(eq(notifications.id, g.all)).run(); g.all = null }
  return { body: null }
}
/** Only what is in the bell of whoever is acting. The CRM itself means everybody's. */
const inBell = () => { const { by } = currentActor(); return by ? eq(sql`coalesce(${notifications.memberId}, ${FIRST_ID})`, by) : undefined }
/** What it was about has been dealt with, so the bell has nothing new to say about it. `everybody`: whoever dealt with it. */
export function markSeen(link: string, everybody = false) {
  if (db.update(notifications).set({ readAt: Date.now() }).where(and(eq(notifications.link, link), isNull(notifications.readAt), everybody ? undefined : inBell())).run().changes) changed('notifications')
}
/** One of theirs, or all of them. Never anybody else's. */
export function readNotices(id?: string) {
  db.update(notifications).set({ readAt: Date.now() }).where(and(isNull(notifications.readAt), id ? eq(notifications.id, id) : undefined, inBell())).run()
  changed('notifications')
}
