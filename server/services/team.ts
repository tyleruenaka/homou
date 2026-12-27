import crypto from 'node:crypto'
import { and, desc, eq, getTableColumns, getTableName, gte, inArray, is, isNull, lte, ne, sql } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { z } from 'zod'
import type { addPeopleInput, meInput, personInput, teamSettingsInput } from '../../shared/inputs.ts'
import { nameFromEmail, type Cover, type MeNow } from '../../shared/people.ts'
import { COLORS, FIRST_ID, MEMBER_RIGHTS, RIGHTS, isPhone, type AssignWhat, type Give, type MemberView, type Right, type Ring, type TeamSettings, type Todo } from '../../shared/team.ts'
import { appointments, assignLog, contacts, db, files, links, mailboxes, memberLogins, members, notifications, numbers, sessions, tasks, turns } from '../db/index.ts'
import * as schema from '../db/schema.ts'
import { pageFor, teamAddress } from '../lib/address.ts'
import { asCrm, changed } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { normalizeEmail, normalizePhone } from '../lib/phone.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { accountIds, inAccount, isSomebodys, mainAccount, state } from '../providers/google-auth.ts'
import { emailProvider, myNumbers } from '../providers/index.ts'
import { notify } from './activity.ts'
import { assign, undoAssign } from './assign.ts'
import { note } from './audit.ts'
import { listConversations } from './conversations.ts'
import { deleteFile } from './files.ts'
import { emailTaken, endLinks, hasPassword, throwOut } from './logins.ts'
import { alone, can, firstPerson, isAdmin, lite, memberOf, newContacts, noRight, savePerson, startTeam, team, type Person } from './members.ts'
import { cannotRing } from './phone-numbers.ts'
import { registrationView } from './registration.ts'
import { fingerprint, linkWorks, newLink } from './sign-in.ts'

/** Why the door for the team is not open although there is one, such as something else using its port. Null: nothing wrong. */
export const teamDoor: { problem: string | null } = { problem: null }

/** What they still lack, the most pressing first. */
function todoOf(p: Person, has: { numbers: string[]; mailboxes: string[] }): Todo[] {
  const out = has.mailboxes.some(id => ['sign_in', 'wrong_secret'].includes(inAccount(id, state).problem ?? '')), stuck = has.numbers.length > 0 && registrationView().numbers.some(n => has.numbers.includes(n.number) && n.state !== 'ready')
  return [...(out ? ['sign_in' as const] : []), ...(has.mailboxes.length ? [] : ['mailbox' as const]), ...(stuck ? ['registration' as const] : []), ...(can(p, 'calls') && !has.numbers.length ? ['calls' as const] : []), ...(p.hours ? [] : ['hours' as const]), ...(p.photoId ? [] : ['photo' as const])]
}
export function viewOf(p: Person): MemberView {
  const has = {
    numbers: db.select({ n: numbers.number }).from(numbers).where(eq(numbers.memberId, p.id)).orderBy(numbers.number).all().map(r => r.n),
    mailboxes: db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.memberId, p.id)).orderBy(mailboxes.createdAt).all().map(r => r.id),
  }
  // Nobody may read these two tables. That somebody has a code, and when they were here, may be known.
  const { seen, twoStep } = asCrm(() => ({
    seen: db.select({ at: sessions.seenAt }).from(sessions).where(eq(sessions.memberId, p.id)).orderBy(desc(sessions.seenAt)).limit(1).get()?.at ?? null,
    twoStep: !!db.select({ totp: memberLogins.totp }).from(memberLogins).where(eq(memberLogins.memberId, p.id)).get()?.totp,
  }))
  return {
    ...lite(p), email: p.email, phone: p.phone, title: p.title, role: p.role, sees: p.role === 'member' ? p.sees : 'all', rights: Object.fromEntries(Object.keys(RIGHTS).map(r => [r, can(p, r as Right)])) as Record<Right, boolean>,
    ...has, number: p.number && has.numbers.includes(p.number) ? p.number : has.numbers[0] ?? null, mailboxId: p.mailboxId && has.mailboxes.includes(p.mailboxId) ? p.mailboxId : has.mailboxes[0] ?? null,
    timezone: p.timezone, locale: p.locale, hours: p.hours, daysOff: p.daysOff, signature: p.signature ?? '', ringPhone: p.ringPhone, ringInHours: p.ringInHours, notices: p.notices, aiCapUsd: p.aiCapUsd,
    lastSeenAt: seen, joinedAt: p.joinedAt, leftAt: p.leftAt, twoStep, todo: todoOf(p, has),
  }
}
/** Who is asking and what the screens need to know about that. `as`: whom they look at it as. */
export function meView(who: Person, door: 'home' | 'team', as: Person | null): MeNow {
  const shown = as ?? who, nobodyElse = alone()
  return { ...viewOf(shown), alone: nobodyElse, team: nobodyElse ? [] : team().sort((a, b) => Number(b.id === shown.id) - Number(a.id === shown.id)).map(lite), door, online: teamAddress() !== null, lookingAs: as && { id: as.id, name: as.name }, hasPassword: hasPassword(who.id) }
}

/** Written the way everything else is, and nobody twice. */
function tidy(id: string, { email, phone, ...patch }: z.infer<typeof personInput>) {
  const out: Partial<Person> = patch
  if (email !== undefined) {
    out.email = normalizeEmail(email)
    if (out.email && emailTaken(out.email, id)) throw new AppError('Somebody in your team already has that email address', { status: 409, code: 'duplicate' })
    if (!out.email && hasPassword(id)) throw new AppError('This email is needed to sign in')
  }
  if (phone !== undefined) {
    out.phone = normalizePhone(phone)
    if (phone?.trim() && !out.phone) throw new AppError(`"${phone}" is not a valid phone number`)
  }
  // The main one of several has to be one of theirs, or messages would go out from somebody else's.
  if (patch.number && !db.select({ n: numbers.number }).from(numbers).where(and(eq(numbers.number, patch.number), eq(numbers.memberId, id))).get()) throw notFound('Number')
  if (patch.mailboxId && !db.select({ id: mailboxes.id }).from(mailboxes).where(and(eq(mailboxes.id, patch.mailboxId), eq(mailboxes.memberId, id))).get()) throw notFound('Mailbox')
  if (patch.photoId && !/^image\/(png|jpeg|webp|gif)$/.test(db.select({ mime: files.mime }).from(files).where(eq(files.id, patch.photoId)).get()?.mime ?? '')) throw new AppError('That is not a picture')
  return out
}
export function changeMe(id: string, patch: z.infer<typeof meInput>): Person {
  const was = memberOf(id)!, now = savePerson(id, tidy(id, patch))
  if (was.email !== now.email) { note('changed', { about: id, detail: { email: { from: was.email, to: now.email } } }); tellOldAddress(was, now, was) }
  if (was.photoId && was.photoId !== now.photoId && db.select({ id: files.id }).from(files).where(and(eq(files.id, was.photoId), eq(files.folder, 'Profile pictures'), sql`coalesce(${files.memberId}, ${FIRST_ID}) = ${id}`)).get()) deleteFile(was.photoId)
  return now
}

// ---- What only admins do ----

/** Whoever asks, as they are now: another owner may have changed them a moment ago. Only an owner has a say about owners and admins. `gone`: it is about somebody who left. */
export function mayChange(id: string, by: Person, gone = false): { me: Person; them: Person } {
  const me = memberOf(by.id), them = personOr404(id)
  if (!me || me.status !== 'active' || !isAdmin(me)) throw noRight('admin')
  if ((them.status === 'left' || them.status === 'leaving') !== gone) throw new AppError(`${them.name} is ${gone ? 'already in your team' : 'not in your team any more'}`)
  if (me.role !== 'owner' && them.role !== 'member' && them.id !== me.id) throw noRight('owner')
  return { me, them }
}
/** The first person's email and password are theirs alone. Whoever could change both could take the whole CRM away from them. They get a new password at the computer itself (POST /in/lost). */
const onlyThemselves = (them: Person, me: Person) => { if (them.id === FIRST_ID && me.id !== FIRST_ID) throw new AppError(`Only ${them.name || 'the first person'} changes this, under My profile`, { status: 403, code: 'no_right' }) }
/** Only what is different from the start, so a right that is added later starts the way it should for everybody. */
const differs = (rights: Partial<Record<Right, boolean>>) => Object.fromEntries(Object.entries(rights).filter(([r, on]) => on !== MEMBER_RIGHTS.includes(r as Right)))
function mayGive(me: Person, { role, rights }: Pick<z.infer<typeof personInput>, 'role' | 'rights'>) {
  if (role && role !== 'member' && me.role !== 'owner') throw noRight('owner')
  for (const [r, on] of Object.entries(rights ?? {})) if (on && !can(me, r as Right)) throw noRight(r as Right)
}
/** Six letters and digits nobody has yet. They stand in the address of a number at Twilio and on the booking page. */
function newShort(): string {
  for (;;) { const s = crypto.randomInt(36 ** 6).toString(36).padStart(6, '0'); if (!db.select({ id: members.id }).from(members).where(eq(members.short, s)).get()) return s }
}
/** Writes down a link and gives it back. Nobody can ask for it again. The one before it ends. */
function linkTo(p: Person, by: Person): string {
  endLinks(p.id)
  const { token, row } = newLink(p.status === 'invited' ? 'invite' : 'reset', p.id, by.id)
  db.insert(links).values(row).run()
  // After the # it is in no log, not even the one of our own server.
  return pageFor(`/join#${token}`)
}
/** `link` is only ever in this answer and in the one of `newLinkFor`. Null while nobody could open it (`teamAddress`). `known`: the addresses that were in the team already. */
export function addPeople({ people, role, sees, rights = {}, mainMailbox }: z.infer<typeof addPeopleInput>, by: Person): { added: { id: string; link: string | null }[]; known: string[] } {
  const added: { id: string; link: string | null }[] = [], known: string[] = []
  db.transaction(() => {
    mayGive(memberOf(by.id)!, { role, rights })
    const fresh: { name: string; email: string | null }[] = []
    for (const p of people) {
      const email = normalizeEmail(p.email)
      if (email && (emailTaken(email) || fresh.some(f => f.email === email))) known.push(email); else fresh.push({ name: p.name || nameFromEmail(email!), email })
    }
    if (!fresh.length) return
    if (alone()) startTeam({ mainMailbox, mainId: mainAccount(), own: accountIds().filter(isSomebodys) })
    for (const [i, p] of fresh.entries()) {
      // One after the other, so they stand in the order they were typed.
      const row = db.insert(members).values({ ...p, createdAt: Date.now() + i, role, sees, rights: role === 'member' ? differs(rights) : {}, short: newShort(), color: COLORS[team().length % COLORS.length] }).returning().get()
      note('added', { about: row.id, detail: { role, sees, name: row.name } })
      added.push({ id: row.id, link: teamAddress() ? linkTo(row, by) : null })
    }
  })
  changed('team', 'me')
  return { added, known }
}
/** A new link, for joining or for a new password. It ends the one before. */
export function newLinkFor(id: string, by: Person): { link: string } {
  const { me, them } = mayChange(id, by)
  if (them.id === me.id) throw new AppError('You change your own password under My profile')
  onlyThemselves(them, me)
  if (them.status === 'paused') throw new AppError(`${them.name} is paused. Let them back in first.`)
  const link = linkTo(them, me)
  note('link_made', { about: id })
  changed('team')
  return { link }
}
/** Tables that only say how somebody works, and go with them. */
const THEIRS_ONLY = ['members', 'member_logins', 'sessions', 'links', 'sign_in_steps', 'audit', 'assign_log', 'notifications', 'turns', 'sync_log', 'sync_conflicts']
/** Whether anything in the CRM names them: something they were given, a list to share out, an automation. */
export function isNamed(id: string): boolean {
  return Object.values(schema).filter(t => is(t, SQLiteTable)).some(t => {
    const name = getTableName(t)
    return !THEIRS_ONLY.includes(name) && Object.entries(getTableColumns(t)).some(([key, c]) => {
      const own = ['assignedId', 'memberId', 'askedId', 'decidedId'].includes(key), list = c.dataType === 'json'
      return (own || list) && !!db.get(own ? sql`select 1 from ${t} where ${c} = ${id} limit 1` : sql`select 1 from ${t} where instr(${c}, ${id}) > 0 limit 1`)
    })
  })
}
/** The link stops working. Somebody who never joined and has nothing is gone with it, and with nobody else left you are alone again. */
export function endLink(id: string, by: Person): { gone: boolean } {
  const { them } = mayChange(id, by), gone = them.status === 'invited' && them.joinedAt === null
  if (gone && isNamed(id)) throw new AppError(`${them.name} has things already. Give them to somebody else first.`, { status: 409, code: 'has_things' })
  db.transaction(() => {
    endLinks(id)
    note('link_ended', { about: gone ? null : id, detail: { name: them.name } })
    if (!gone) return
    for (const t of [notifications, turns, links]) db.delete(t).where(eq(t.memberId, id)).run()
    db.delete(members).where(eq(members.id, id)).run()
  })
  changed('team', 'me')
  return { gone }
}
/** Checks in the same transaction who may do that: only an owner makes or changes owners and admins, nobody their own role, and nobody gives a right they do not have. */
export function changePerson(id: string, patch: z.infer<typeof personInput>, by: Person): MemberView {
  return db.transaction(() => {
    const { me, them } = mayChange(id, by), standing = ['role', 'sees', 'rights'] as const
    if (standing.some(k => patch[k] !== undefined)) {
      if (id === FIRST_ID) throw new AppError(`${them.name || 'The first person'} started this CRM and stays its owner`, { status: 403, code: 'no_right' })
      if (id === me.id) throw new AppError('Nobody changes their own role. Ask another owner.', { status: 403, code: 'no_right' })
      mayGive(me, patch)
    }
    if (patch.email !== undefined) onlyThemselves(them, me)
    // Both cost money.
    if ((patch.ringPhone || patch.aiCapUsd !== undefined) && me.role !== 'owner') throw noRight('owner')
    if (patch.ringPhone && !(patch.phone ?? them.phone)) throw new AppError(them.name ? `Add the phone number of ${them.name} first` : 'Add your phone number first')
    const why = patch.ringPhone && cannotRing(patch.phone ?? them.phone)
    if (why) throw new AppError(why)
    const next = tidy(id, patch), role = next.role ?? them.role
    if (patch.rights) next.rights = differs({ ...them.rights, ...patch.rights })
    // What an admin was once held back by does not come back by itself.
    if (role !== 'member' && next.role) Object.assign(next, { sees: 'all', rights: {} })
    const now = savePerson(id, next), changes = Object.fromEntries((['role', 'sees', 'rights', 'email', 'ringPhone', 'aiCapUsd'] as const).filter(k => JSON.stringify(them[k]) !== JSON.stringify(now[k])).map(k => [k, { from: them[k], to: now[k] }]))
    if (Object.keys(changes).length) note('changed', { about: id, detail: changes })
    tellOldAddress(them, now, me)
    return viewOf(now)
  })
}
/** Signed out at once and passed over by everything that is shared out. All they have stays theirs. */
export function pause(id: string, on: boolean, by: Person): MemberView {
  return db.transaction(() => {
    const { me, them } = mayChange(id, by)
    if (id === FIRST_ID || id === me.id) throw new AppError(id === me.id ? 'You cannot pause yourself' : `${them.name} started this CRM and stays in it`, { status: 403, code: 'no_right' })
    if (on === (them.status === 'paused')) return viewOf(them)
    if (on) throwOut(id)
    const now = savePerson(id, { status: on ? 'paused' : them.joinedAt ? 'active' : 'invited' })
    note(on ? 'paused' : 'resumed', { about: id })
    return viewOf(now)
  })
}
/** Somebody else used their link. Whoever that was is out, and they get a new one. */
export function notThem(id: string, by: Person): { link: string } {
  return db.transaction(() => {
    const { me, them } = mayChange(id, by)
    if (id === me.id || id === FIRST_ID) throw noRight('owner')
    throwOut(id, true)
    const link = linkTo(savePerson(id, { status: 'invited', joinedAt: null }), me)
    note('not_me', { about: id })
    return { link }
  })
}
const safe = (text: string) => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
/** From the main mailbox to somebody of the team. It belongs to no contact, so it goes the way a test email does (workflows/email.ts). */
function mailTo(to: string, subject: string, lines: string[]) {
  const box = mainAccount(), provider = emailProvider({ sample: false }, box), html = lines.map(l => `<p>${l.startsWith('http') ? `<a href="${safe(l)}">${safe(l)}</a>` : safe(l)}</p>`).join('')
  return provider.send({
    id: crypto.randomUUID(), conversationId: '', contactId: '', channel: 'email', direction: 'out', status: 'sending', subject, body: lines.join('\n\n'), html, fromAddress: null, toAddress: to, cc: null, bcc: null, provider: provider.name, providerId: null,
    threadId: '', rfcMessageId: null, error: null, source: 'me', runId: null, mailboxId: box === 'main' ? null : box, workflowId: null, stepId: null, memberId: null, mentionIds: null, offer: false, simulated: false, scheduledAt: null, createdAt: Date.now(), call: null, files: [],
  })
}
/**
 * They sign in with another email from now on, and hear of it where they were known before: whoever got at their account cannot read that. Without a mailbox to send from,
 * only the log and the bell say so.
 */
function tellOldAddress(was: Person, now: Person, by: Person) {
  if (!was.email || was.email === now.email || !hasPassword(was.id)) return
  const self = by.id === was.id, business = getAccount().businessName || 'your CRM', boss = team().find(p => p.role === 'owner' && p.id !== was.id && p.status === 'active')
  if (!self) notify(`You sign in with ${now.email} now`, { to: [was.id], body: `${by.name} changed it. It was ${was.email}.`, link: '/settings/profile' })
  // Once it is saved.
  void Promise.resolve().then(() => mailTo(was.email!, 'Your email to sign in was changed', [
    `Hi ${was.name.split(' ')[0]},`, `${self ? 'Your' : `${by.name} changed your`} email to sign in to ${business}${self ? ' was changed' : ''}. It is ${now.email} now, and this address does not work there any more.`,
    self ? `If that was not you, somebody else is signed in as you. ${boss ? `Tell ${boss.name} right away.` : 'Open the CRM on the computer it runs on and choose a new password.'}` : `If that is not right, ask ${by.name}.`,
  ])).catch(err => console.error('[old address]', (err as Error).message))
}
/** Sends a link that was just made. */
export async function mailLink(id: string, address: string, by: Person): Promise<void> {
  const { them } = mayChange(id, by), row = db.select().from(links).where(eq(links.tokenHash, fingerprint(address.split('#')[1] ?? ''))).get()
  if (row?.memberId !== id || !linkWorks(row, them, memberOf(row.byId) ?? undefined)) throw new AppError('That link does not work any more. Make a new one.', { status: 410, code: 'used' })
  if (!them.email) throw new AppError(`Add an email for ${them.name} first`)
  const business = getAccount().businessName, first = row.kind === 'invite', days = first ? '7 days' : '24 hours'
  const lines = [`Hi ${them.name.split(' ')[0]},`, first ? `${by.name || 'Somebody'} added you to the CRM${business && ` of ${business}`}. Open this link and choose a password:` : 'Open this link and choose a new password:', pageFor(`/join#${address.split('#')[1]}`), `It works once, for ${days}. Do not pass it on: whoever has it gets in as you.`]
  const sent = await mailTo(them.email, first ? `${by.name || 'Your team'} invited you${business && ` to ${business}`}` : 'Your new password', lines).catch(err => { throw new AppError((err as Error).message, { status: 502, code: 'not_sent' }) })
  if (sent.simulated) throw new AppError('Practice mode is on, so nothing was sent. Copy the link and send it yourself.', { code: 'not_sent' })
}

// ---- Somebody is away ----

/** What of theirs cannot wait until they are back: meetings and tasks that are due by then, and whoever waits for an answer. */
function waitingFor(p: Person): Partial<Record<AssignWhat, string[]>> {
  const now = Date.now(), until = Math.max(p.awayUntil ?? 0, now), ids = (rows: { id: string }[]) => rows.map(r => r.id)
  return {
    appointments: ids(db.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.assignedId, p.id), gte(appointments.startAt, now), lte(appointments.startAt, until), inArray(appointments.status, ['unconfirmed', 'confirmed']))).all()),
    tasks: ids(db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.assignedId, p.id), isNull(tasks.completedAt), lte(tasks.dueAt, until))).all()),
    contacts: listConversations({ view: 'needs_reply', who: p.id, limit: 1_000 }).map(c => c.contactId),
  }
}
export const lent = (id: string) => db.select({ id: assignLog.id, by: assignLog.byId }).from(assignLog).where(and(eq(assignLog.why, 'away'), eq(assignLog.fromId, id), isNull(assignLog.undoneAt))).all()
export const coverOf = (id: string): Cover => asCrm(() => { const w = waitingFor(personOr404(id)); return { waiting: { appointments: w.appointments!.length, tasks: w.tasks!.length, contacts: w.contacts!.length }, given: lent(id).length } })
/** Somebody else looks after it until they are back. All other contacts stay theirs. */
export function coverFor(id: string, to: Give): Cover {
  const p = personOr404(id)
  for (const [what, ids] of Object.entries(waitingFor(p)) as [AssignWhat, string[]][]) if (ids.length) assign({ what, ids, to, awayId: id })
  return coverOf(id)
}
/** They are back: what the others did not finish is theirs again. */
export function endCover(id: string): { back: number; left: number } {
  const all = lent(personOr404(id).id).map(l => undoAssign(l.id))
  return { back: all.reduce((n, r) => n + r.back, 0), left: all.reduce((n, r) => n + r.left, 0) }
}

export function teamSettings(): TeamSettings {
  const firstOnly = (ring: Ring) => ring.flat().includes(FIRST_ID) && ring.every(g => g !== 'everyone' && g.every(id => id === FIRST_ID || isPhone(id)))
  const known = new Set(db.select().from(numbers).all().filter(r => r.memberId || (r.ring && !firstOnly(r.ring))).map(r => r.number)), asked = getSetting<string[]>('team_asked') ?? []
  return {
    newContacts: newContacts(), online: teamAddress() !== null, address: teamAddress(), doorProblem: teamDoor.problem,
    ask: { ring: asked.includes('ring') || alone() ? [] : myNumbers().map(n => n.number).filter(n => !known.has(n)), unassigned: alone() ? 0 : db.select({ n: sql<number>`count(*)` }).from(contacts).where(isNull(contacts.assignedId)).get()!.n },
  }
}
export function saveTeamSettings({ newContacts: next, asked }: z.infer<typeof teamSettingsInput>): TeamSettings {
  if (next) setSetting('new_contacts', next)
  if (asked) setSetting('team_asked', [...new Set([...getSetting<string[]>('team_asked') ?? [], asked])])
  if (next) note('settings', { detail: { newContacts: next.to.kind } })
  changed('team')
  return teamSettings()
}
/** All contacts that belong to nobody, in one go, for the first day of a team. */
export function takeUnassigned(by: Person) {
  const ids = db.select({ id: contacts.id }).from(contacts).where(isNull(contacts.assignedId)).all().map(c => c.id)
  return ids.length ? assign({ what: 'contacts', ids, to: { kind: 'member', id: by.id } }) : null
}
export function personOr404(id: string): Person {
  const p = memberOf(id)
  if (!p) throw notFound('Teammate')
  return p
}
