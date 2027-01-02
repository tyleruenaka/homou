import { eq } from 'drizzle-orm'
import { FIRST_ID, type MemberLite, type Role } from '../../shared/team.ts'
import type { AccountSettings } from '../../shared/types.ts'
import type { WorkspaceView } from '../../shared/workspaces.ts'
import { db, memberLogins } from '../db/index.ts'
import type { Count } from '../host/usage.ts'
import { home } from '../host/work.ts'
import { teamAddress } from '../lib/address.ts'
import { asCrm, changed, runAs } from '../lib/bus.ts'
import type { Visitor } from '../lib/door.ts'
import { duty } from '../lib/duty.ts'
import { AppError } from '../lib/errors.ts'
import { isGone } from '../lib/gone.ts'
import { ask, keeper, usedElsewhere } from '../lib/inside.ts'
import { BASE, WORKSPACE } from '../lib/paths.ts'
import { getAccount, getSetting, removeSetting, setAccount, setSecret, setSetting } from '../lib/settings.ts'
import { unreadCount } from './conversations.ts'
import { listSites } from './leads.ts'
import { eyesOf, isAdmin, isHere, memberOf, team } from './members.ts'
import { somethingBefore } from './upcoming.ts'

export const allIds = () => ['', ...keeper.ids()]

export type About = Omit<WorkspaceView, 'here'> & { member: { role: Role; status: MemberLite['status']; admin: boolean } | null }
export const about = (memberId: string): About => asCrm(() => {
  const who = memberOf(memberId)
  return {
    id: WORKSPACE, name: getAccount().businessName, logo: getSetting<string>('logo') ?? '', people: team().filter(isHere).length,
    unread: who?.status === 'active' ? runAs({ actor: 'me', by: who.id, eyes: eyesOf(who), looks: true, depth: 0 }, () => unreadCount()) : 0,
    member: who && { role: who.role, status: who.status, admin: isAdmin(who) },
  }
})
const SOON = 5_000
export async function listAll(memberId: string, all = false): Promise<About[]> {
  const rest = await Promise.all(keeper.ids().map(id => ask<About>(id, 'about', { for: memberId }, all ? undefined : SOON).catch(err => { if (all) throw err; return null })))
  return [about(memberId), ...rest.filter(w => w !== null)]
}
export async function workspacesOf({ person, as }: Visitor): Promise<WorkspaceView[]> {
  const mine = () => [about((as ?? person).id)], all = as ? mine() : WORKSPACE ? await ask<About[]>('', 'list', { for: person.id }).catch(mine) : await listAll(person.id)
  return all.filter(w => w.id === WORKSPACE || w.member?.status === 'active').map(({ member: _, ...w }) => ({ ...w, here: w.id === WORKSPACE }))
}

export type Beginning = { account: Partial<AccountSettings>; login: typeof memberLogins.$inferSelect | null; key: string | null; address: string | null }
let last: Promise<unknown> = Promise.resolve()
export function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = last.then(job, job)
  last = mine
  return mine
}
export function assertAwake() {
  if (duty.asleep() || duty.closing) throw new AppError('Your CRM is not on this computer right now', { status: 503, code: 'away' })
  if (home().heir) throw new AppError('A workspace is being deleted right now. Try again in a moment.', { status: 409, code: 'busy' })
}
async function make(id: string, name: string, fill: () => Promise<unknown> = async () => {}) {
  assertAwake()
  const { ownerName, ownerEmail, ownerPhone, timezone, currency } = getAccount()
  const login = asCrm(() => db.select().from(memberLogins).where(eq(memberLogins.memberId, FIRST_ID)).get()) ?? null
  await keeper.make(id, async () => {
    await ask(id, 'begin', { account: { businessName: name, ownerName, ownerEmail, ownerPhone, timezone, currency }, login, key: getSetting('sign_in_key'), address: teamAddress() } satisfies Beginning)
    await fill()
  })
  changed('workspaces')
  return { id }
}
export const addWorkspace = (name: string): Promise<{ id: string }> => (WORKSPACE ? ask('', 'add', { name }, 120_000) : inTurn(() => make(Date.now().toString(36), name)))
export const bringHere = (found: { id: string; name: string | null }[], fill: (id: string) => Promise<unknown>) => inTurn(async () => {
  let noRoom: { names: string[]; why: string } | null = null
  for (const { id, name } of found) if (!keeper.ids().includes(id) && !isGone(id)) await make(id, name ?? '', () => fill(id)).catch(err => {
    console.error(`[workspace ${id}]`, err)
    if (err instanceof AppError && err.code === 'no_room') noRoom = { names: [...noRoom?.names ?? [], name || 'A workspace'], why: err.message }
  })
  return noRoom as { names: string[]; why: string } | null
})
export function begin({ account, login, key, address }: Beginning) {
  if (!getSetting('first_run')) throw new AppError('This workspace is in use already', { status: 409, code: 'in_use' })
  setAccount(account)
  if (login) db.insert(memberLogins).values(login).run()
  if (key) setSecret('sign_in_key', key)
  takeAddress(address)
  removeSetting('first_run')
}

export function takeAddress(first: string | null) {
  const next = first && `${first}${BASE}`
  if (next === teamAddress()) return
  if (next) setSetting('team_address', next); else removeSetting('team_address')
  changed('host', 'team', 'me', 'needs', 'calendars', 'cloud', 'google')
}
export const tellAddress = (ids = keeper.ids()) => Promise.all(ids.map(id => ask(id, 'address', { address: teamAddress() }).catch(err => console.error(`[workspace ${id}]`, err.message))))

type Needs = { unread: number; awake: boolean }
const DAY = 24 * 3_600_000
export async function appNeeds(): Promise<Needs> {
  const all: Needs[] = [duty.asleep() ? { unread: 0, awake: false } : { unread: unreadCount(), awake: somethingBefore(Date.now() + DAY) }]
  if (!WORKSPACE) for (const more of await Promise.all(keeper.ids().map(id => ask<Needs>(id, 'needs', {}, SOON / 2).catch(() => null)))) if (more) all.push(more)
  return { unread: all.reduce((sum, w) => sum + w.unread, 0), awake: all.some(w => w.awake) }
}

export const usageElsewhere = () => Promise.all(keeper.ids().map(id => ask<Count | null>(id, 'usage', {}, SOON).catch(() => null)))

export async function sitesOfAll() {
  if (duty.asleep() && Object.keys(home().others).length) throw new AppError('Your CRM is not on this computer right now', { status: 503, code: 'away' })
  return [...listSites().map(s => s.id), ...(await usedElsewhere()).flatMap(u => u.sites)]
}
