import fs from 'node:fs'
import { HOST_NAMES } from '../../shared/host.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { WAS, type LeavingView } from '../../shared/workspaces.ts'
import { home, placeOf, saveHome } from '../host/work.ts'
import { teamAddress } from '../lib/address.ts'
import { backupNow, startAnew, startsAgain } from '../lib/backup.ts'
import { changed } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { allGone, forgetGone, hasMoved, isGone, noteGone } from '../lib/gone.ts'
import { ask, keeper, others } from '../lib/inside.ts'
import { BACKUP_DIR, WORKSPACE } from '../lib/paths.ts'
import { getAccount, setSetting } from '../lib/settings.ts'
import { link } from '../sync/state.ts'
import { allAccounts, forgetAccounts } from './accounts.ts'
import { handOn, keepInStep } from './logins.ts'
import { isHere, team } from './members.ts'
import { assertAnswers, deadPlaces, emptyPlace, follow, placeLeft, removeLateFiles } from './sync.ts'
import { outside, takeDown } from './take-down.ts'
import { about, assertAwake, inTurn, type About } from './workspaces.ts'

const LONG = 10 * 60_000
const nameOf = () => getAccount().businessName || 'Homou'
const onlyOne = () => new AppError('This is your only workspace, so it cannot be deleted. Add another one first.', { status: 409, code: 'only_one' })

const MOVING = 'Your CRM is moving right now. Delete the workspace once that is done.'
const noHeir = () => new AppError('None of your other workspaces answers right now, so none can take the place of this one. Try again in a moment.', { status: 503, code: 'workspace_away' })
function held(): LeavingView['stop'] {
  const { host, phase, secret } = home()
  if (process.env.CRM_HOST) return { text: 'Your CRM runs online through this workspace. Bring it back to your computer first, then delete the workspace there. After that you can host your CRM again from the one that takes its place.', link: null }
  if (phase !== 'here') return { text: MOVING, link: null }
  if (secret) return { text: `The locked copy of your CRM at ${HOST_NAMES[host!]} belongs to this workspace. Remove it first. After that you can host your CRM again from the one that takes its place.`, link: '/settings/connections#online' }
  if (link() && !link()!.alone) return { text: 'Another computer uses the same Supabase project, and what was done there could get lost. Disconnect Supabase there first, then here. A computer you do not use any more stops counting after 30 days.', link: '/settings/connections#supabase' }
  return link() && { text: 'Supabase is connected in this workspace, and all the others use it from here. Disconnect it first, then connect it again in the one that takes its place.', link: '/settings/connections#supabase' }
}

export async function mayGo() {
  assertAwake()
  const { host, phase, secret } = home()
  if (phase !== 'here') throw new AppError(MOVING, { status: 409, code: 'moving' })
  await assertAnswers()
  return { copy: secret && host ? HOST_NAMES[host] : null }
}
async function next(): Promise<About | null> {
  for (const id of keeper.ids()) { const there = await ask<About>(id, 'about', { for: FIRST_ID }).catch(() => null); if (there) return there }
  return null
}
export async function leaving(): Promise<LeavingView> {
  const { goes, stays } = outside(), only = !(await others()).length, heir = WORKSPACE || only ? null : await next(), stop = WORKSPACE ? null : held() ?? (only || heir ? null : { text: noHeir().message, link: null }), left = WORKSPACE ? null : placeLeft()
  const copy = WORKSPACE ? (await ask<Awaited<ReturnType<typeof mayGo>>>('', 'may-go', {}, 120_000)).copy : null
  return { name: nameOf(), only, stop, takesOver: heir && (heir.name || 'Homou'), goes, stays: [...stays, ...(left ? [`The copy in your Supabase project ${left.name}. ${left.alone ? 'It is emptied once you connect that project again.' : 'Another computer may still work with it.'}`] : []), ...(copy ? [`The locked copy from when your CRM ran at ${copy}. Remove it under Connections in the first workspace.`] : [])] }
}

type Deleted = { startsAgain: boolean | null; heir: string | null }
let going = false
export async function deleteThis({ confirm, anyway }: { confirm: string; anyway: boolean }): Promise<Deleted> {
  if (!(await others()).length) throw onlyOne()
  if (confirm.trim().toLowerCase() !== nameOf().trim().toLowerCase()) throw new AppError(`Type "${nameOf()}" to delete this workspace`, { code: 'invalid' })
  const stop = WORKSPACE ? null : held()
  if (stop) throw new AppError(stop.text, { status: 409, code: 'in_use' })
  if (WORKSPACE) await ask('', 'may-go', {}, 120_000); else { await mayGo(); if (!await next()) throw noHeir() }
  if (going) throw new AppError('This workspace is being deleted already', { status: 409, code: 'busy' })
  going = true
  try {
    await takeDown(anyway)
    await keepInStep()
    for (const p of team().filter(isHere)) await handOn(p.id)
    const accounts = allAccounts()
    if (!WORKSPACE) return await handOver(accounts)
    await ask('', 'remove', { id: WORKSPACE, accounts }, LONG)
    return { startsAgain: null, heir: null }
  } catch (err) { going = false; throw err }
}

export const remove = ({ id, accounts }: { id: string; accounts: string[] }) => inTurn(async () => {
  await mayGo()
  if (!keeper.ids().includes(id)) throw notFound('Workspace')
  await emptyPlace(id)
  noteGone(id)
  forgetAccounts(accounts)
  void keeper.remove(id).then(() => removeLateFiles(id)).catch(err => console.error(`[workspace ${id}] could not be taken away:`, err))
  changed('workspaces', 'accounts')
})
async function keepLast(id: string) {
  const { db } = placeOf(id)
  if (fs.existsSync(db)) await backupNow({ db, backups: BACKUP_DIR })
}
export const removeGone = () => inTurn(async () => {
  if (home().phase !== 'here') return
  for (const id of keeper.ids().filter(isGone)) {
    if (!hasMoved(id)) {
      const { used } = await ask<{ used: boolean | null }>(id, 'used', {}, 120_000).catch(() => ({ used: null }))
      if (used) forgetGone(id)
      if (used !== false) continue
      await ask(id, 'take-down', {}, LONG).catch(err => console.error(`[workspace ${id}]`, (err as Error).message))
    }
    if (hasMoved(id)) await keepLast(id)
    await keeper.remove(id)
    if (hasMoved(id)) await emptyPlace(id).catch(err => console.error(`[workspace ${id}]`, (err as Error).message))
    changed('workspaces')
  }
})

const handOver = (accounts: string[]) => inTurn(async (): Promise<Deleted> => {
  assertAwake()
  const stop = held(), heir = await next()
  if (stop) throw new AppError(stop.text, { status: 409, code: 'in_use' })
  if (!keeper.ids().length) throw onlyOne()
  if (!heir) throw noHeir()
  await ask(heir.id, 'take-over', { accounts, address: teamAddress(), gone: allGone(), dead: [...deadPlaces(), ...(placeLeft()?.alone ? [placeLeft()!] : [])] } satisfies Inheritance, LONG)
  saveHome({ heir: { id: heir.id, moves: false } })
  startAnew()
  return { startsAgain, heir: heir.id }
})
type Inheritance = { accounts: string[]; address: string | null; gone: ReturnType<typeof allGone>; dead: ReturnType<typeof deadPlaces> }
export async function takeOver({ accounts, address, gone, dead }: Inheritance) {
  await follow(null)
  forgetAccounts(accounts)
  for (const [id, why] of gone) noteGone(id, why)
  noteGone(WORKSPACE, 'moved')
  setSetting('supabase_dead', dead)
  setSetting(WAS, WORKSPACE)
  if (address) setSetting('team_address', address)
}
