import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { desc } from 'drizzle-orm'
import type { FoundCrm, Keep, Project, ProjectList, ProjectLook, SupabaseStatus } from '../../shared/sync.ts'
import { claudeStatus } from '../ai/client.ts'
import { db, sqlite, syncConflicts, syncFiles, withDeleted } from '../db/index.ts'
import { DATA } from '../db/update.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { isWorkspaceId } from '../../shared/workspaces.ts'
import { changed, currentActor, onTopics, tabsOpen } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { AppError } from '../lib/errors.ts'
import { isGone } from '../lib/gone.ts'
import { ask, keeper } from '../lib/inside.ts'
import { ROOT, WORKSPACE } from '../lib/paths.ts'
import { getSetting, removeSetting, setQuietly, setSecret, setSetting } from '../lib/settings.ts'
import { ownUrl } from '../providers/cloud.ts'
import { connectedMailboxIds, mainEmailAccount, providerMailbox } from '../providers/email-adapter.ts'
import { choiceOf, inOrder } from '../providers/twilio-setup.ts'
import { phone } from '../providers/twilio.ts'
import { notify } from './activity.ts'
import { removeGone } from './delete-workspace.ts'
import { bringHere } from './workspaces.ts'
import { holderIsOlder, isWaitedFor, mine, missingHere, resetDuty, startOfDay, theHolder, thisComputer, want, workHere, workState } from '../sync/duty.ts'
import { forgetAttempt } from '../sync/convert.ts'
import { forgetLive, live, logEverything, startEngine, syncNow, waiting, whileStill } from '../sync/engine.ts'
import { filesTooBig, filesWaiting } from '../sync/files.ts'
import { access, link, RENEW, renewKey, saveLink, SECRET, setLink, setStandby } from '../sync/state.ts'
import { cleanToken, createProject, emptyOut, listObjects, listProjects, lookInside, NEWER, newSecret, PUBLIC_BUCKET, removeObjects, rpc, SCHEMA, setUp, SupabaseError, TAKEN, TOKEN_PAGE, VERSION, wholeSetup, type About, type Access } from '../sync/supabase.ts'
import { partsOf, stopWatching, tableOf, TABLES, watchChanges, type Wire } from '../sync/tables.ts'

mine.reach = () => {
  return { phone: phone.connected() ? phone.from() : null, phones: inOrder().map(choiceOf), mail: Object.fromEntries(connectedMailboxIds().map(id => [id, providerMailbox(id).from() ?? 'a mailbox'])), everyday: mainEmailAccount(), page: ownUrl(), claude: claudeStatus().connected }
}

mine.tookOver = (from, missing, asked, older) => {
  // Practice mode would quietly swallow what used to go out for real.
  if (missing.some(m => m !== 'AI' && m !== 'Cloudflare')) setSetting('practice_mode', false)
  const list = new Intl.ListFormat('en').format(missing), who = from ?? 'The other computer'
  if (missing.length) notify(`Connect ${list} on ${thisComputer()}`, { body: `${who} did the sending until now. Sign-ins stay on the computer they were made on, so this one needs its own.`, link: '/settings/connections' })
  else if (!asked) notify(`${thisComputer()} now does the sending and the automations`, { body: older ? `${who} still has an older version of the CRM. Update it too, and you can use it again.` : `${who} has not been heard from for a while.`, link: '/settings/connections#supabase' })
}

export function startSync() {
  startOfDay()
  startEngine(tabsOpen)
  if (!WORKSPACE) onTopics(topics => { if (topics.includes('workspaces')) void share() })
}

/** Before the CRM closes: what was just changed goes up, if there is time. If not, it does so at the next start. */
export const lastSync = () => (link() && !live.trouble ? syncNow().catch(() => {}) : Promise.resolve())

// ---- Connecting ----

const dashboard = (ref: string, page = '') => `https://supabase.com/dashboard/project/${ref}${page}`
const paused = (ref: string) => new AppError('This project is paused. Open it in Supabase and choose Resume project. It takes a few minutes until it can be used.', { status: 409, code: 'paused', data: { url: dashboard(ref) } })

export const projects = async (token: string): Promise<ProjectList> => listProjects(cleanToken(token))
export const newProject = async (input: { token: string; name: string; organization: string; region: 'americas' | 'emea' | 'apac' }): Promise<Project> => createProject(cleanToken(input.token), input)

function foundIn(...abouts: (About | null)[]): FoundCrm | null {
  const full = abouts.filter(a => a !== null).filter(a => a.rows > 0), add = (what: 'people' | 'rows') => full.reduce((sum, a) => sum + a[what], 0), computers = full.flatMap(a => a.computers).sort((a, b) => b.seenAt - a.seenAt)
  return full.length ? { people: add('people'), rows: add('rows'), computers, lastUsedAt: computers[0]?.seenAt ?? null, ...(full.length > 1 && { workspaces: full.length }) } : null
}
async function inspect(token: string, ref: string) {
  const project = (await listProjects(token)).projects.find(p => p.ref === ref)
  if (!project) throw new AppError('This project is not in your account any more. Pick another one.', { status: 404, code: 'not_found' })
  if (project.state === 'paused') throw paused(ref)
  if (project.state !== 'ready') throw new AppError(project.state === 'starting' ? 'This project is still starting. Try again in a minute.' : 'Something is wrong with this project. Open it in Supabase to see what.', { status: 409, code: project.state, data: { url: dashboard(ref) } })
  const { taken, about, openBucket, others } = await lookInside(token, ref)
  if (taken) throw new AppError(TAKEN, { status: 409, code: 'taken' })
  if ([about, ...others.map(o => o.about)].some(a => a && (a.version > VERSION || (a.data ?? 0) > DATA))) throw new AppError(NEWER, { status: 409, code: 'newer' })
  if (openBucket) throw new AppError(PUBLIC_BUCKET, { status: 409, code: 'taken' })
  const isOld = !!about && deadPlaces().some(d => d.ref === ref && d.epoch === about.epoch), dead = [...(isOld ? [''] : []), ...others.filter(o => isGone(o.id) && o.about.rows).map(o => o.id)], isDead = (id: string) => isOld && dead.includes(id)
  return { project, about: isOld ? null : about, others, dead, isOld, found: foundIn(isOld ? null : about, ...others.filter(o => !isDead(o.id)).map(o => o.about)) }
}
/** What is in a project, and what would be made. Changes nothing. */
export async function look(token: string, ref: string): Promise<ProjectLook> {
  const { found } = await inspect(cleanToken(token), ref)
  return { tables: TABLES.map(t => t.name), found }
}
export const setupText = () => wholeSetup()

const hasCrm = (found: FoundCrm) => new AppError('There is a CRM in this project already. Choose which one to keep.', { status: 409, code: 'has_crm', data: found })
let connecting = false
export async function connect(input: { token: string; ref: string; keep?: Keep }): Promise<SupabaseStatus> {
  if (link()) throw new AppError('Disconnect the project that is connected now first')
  if (connecting) throw new AppError('It is being connected already', { status: 409, code: 'busy' })
  connecting = true
  try {
    const token = cleanToken(input.token), { project, about, others, dead, isOld, found } = await inspect(token, input.ref), keep = found && input.keep
    if (found && !keep) throw hasCrm(found)
    // The token is used for this and forgotten. Only the project's own secret key is kept.
    const to = await setUpHere(token, input.ref)
    if (keep === 'mine') for (const { id } of others) if (!keeper.ids().includes(id)) await emptyOut(token, input.ref, id)
    if (isOld || keep === 'mine') for (const id of dead) await clearPlace({ ...to, workspace: id })
    await begin(to, project, about?.rows ? keep! : 'mine')
    tellOthers(keep ?? null)
    return status()
  } finally { connecting = false }
}
/** This computer keeps a key of its own to renew the functions in there later, so an update never asks for a token again. */
async function setUpHere(token: string, ref: string): Promise<Access> {
  const secret = getSetting<string>(RENEW) ?? newSecret(), to = await setUp(token, ref, secret)
  setSecret(RENEW, secret)
  return to
}
async function begin(...how: Parameters<typeof beginNow>) {
  await whileStill(() => beginNow(...how))
  syncNow().catch(err => console.error('[supabase]', err))
}
async function beginNow(to: Access, project: Pick<Project, 'name' | 'organization'> & { region?: string }, wanted: Keep, turn?: string) {
  // Coming back under a new name. The old one must not stay behind as the computer that does the work.
  const before = link()
  if (before) await rpc(to, 'sync_leave', { device: before.device })
  let about = await rpc<About>(to, 'sync_about', undefined)
  const keep = about.rows || about.computers.length ? wanted : 'mine'
  if (keep === 'mine' && about.rows) { await rpc(to, 'sync_reset', {}); about = await rpc<About>(to, 'sync_about', undefined) }
  setSecret(SECRET, to.key)
  removeSetting(LEFT)
  db.delete(syncFiles).run()
  setStandby(false)
  forgetAttempt()
  setLink({
    ref: to.ref, name: project.name, organization: project.organization, region: project.region, device: randomUUID(), epoch: about.epoch, after: 0, pushNo: 0, offset: 0,
    // With its own data it goes on working all along. With someone else's, it asks first who does the work there.
    ...(keep === 'mine' ? { phase: 'up' as const, total: 0, mine: true, alone: true } : { phase: 'down' as const, total: about.rows, mine: false, alone: false }), ...(turn && { turn }),
  })
  watchChanges()
  if (keep === 'mine') saveLink({ total: logEverything() })
  resetDuty()
  forgetLive()
  changed('supabase', 'connections')
}
/** A new token for the same project: for a key that was revoked, tables that were deleted or a newer version that needs more. */
export async function renew(input: string): Promise<SupabaseStatus> {
  const l = link()
  if (!l) throw new AppError('Connect a project first')
  const token = cleanToken(input)
  await inspect(token, l.ref)
  const to = await setUpHere(token, l.ref), about = await rpc<About>(to, 'sync_about', undefined)
  setSecret(SECRET, to.key)
  forgetLive()
  if (about.epoch !== l.epoch) {
    if (!about.rows) await begin(to, l, 'mine')
    else saveLink({ apart: 'replaced', mine: false })
  } else { saveLink({ check: true }); await syncNow().catch(err => console.error('[supabase]', err)) }
  tellOthers(null)
  changed('supabase', 'connections')
  return status()
}
/** The two sides have drifted apart, and only the owner can say which one is right. */
export async function choose(keep: Keep): Promise<SupabaseStatus> {
  const l = link(), to = access()
  if (!l || !to) throw new AppError('Connect a project first')
  try { await begin(to, l, keep) } catch (err) { throw err instanceof SupabaseError ? plain(err) : err }
  if (!WORKSPACE) tellOthers(keep)
  return status()
}
const plain = (err: SupabaseError) => (/crm_newer/.test(err.message) ? new AppError(NEWER, { status: 409, code: 'newer' }) : new AppError(err.kind === 'offline' || err.kind === 'unknown_host' ? 'Could not reach Supabase. Check your internet connection and try again.' : 'Supabase does not answer properly right now. Try again in a minute.', { status: 502, code: 'supabase' }))
export async function compare(): Promise<FoundCrm | null> {
  const to = access()
  if (!to) throw new AppError('Connect a project first')
  try { return foundIn(await rpc<About>(to, 'sync_about', undefined)) } catch (err) { throw err instanceof SupabaseError ? plain(err) : err }
}

/** Everything stays where it is, on both sides. */
export async function disconnect(): Promise<SupabaseStatus> {
  if (!link()) return status()
  if (process.env.CRM_HOST === 'vercel') throw new AppError('Your CRM runs at Vercel and keeps its data in this Supabase project. Bring your CRM back to your computer first, then disconnect.', { status: 409, code: 'in_use' })
  await leave()
  void share(true)
  return status()
}
async function leave() {
  const l = link()!, to = access()
  if (to && !l.apart && l.phase !== 'down') {
    // What was changed in the last seconds goes along, if Supabase answers.
    if (l.phase === 'live' && !live.trouble) await Promise.race([syncNow().catch(() => {}), new Promise(resolve => setTimeout(resolve, 8_000).unref())])
    await rpc(to, 'sync_leave', { device: l.device, secret: getSetting(RENEW) }).catch(() => {})
  }
  // Without this, both copies would send the same follow-ups.
  setQuietly(LEFT, { ref: l.ref, epoch: l.epoch, name: l.name, alone: l.alone } satisfies Left)
  setStandby(!link()!.alone || l.apart === 'replaced')
  setLink(null)
  removeSetting(SECRET)
  removeSetting(RENEW)
  forgetAttempt()
  stopWatching()
  db.delete(syncFiles).run()
  resetDuty()
  forgetLive()
  changed('supabase', 'connections')
}

type Left = { ref: string; epoch: string; name: string; alone: boolean }
const LEFT = 'supabase_left', DEAD = 'supabase_dead'
const LOOK = 5 * 60_000, PASSES = ['offline', 'busy', 'slow', 'failed', 'data']
type Shared = Pick<Project, 'ref' | 'name' | 'organization'> & { region?: string; key: string; renew: string; turn?: string; keep?: Keep | null }
export type FromFirst = Shared | 'waits' | null
const told = new Map<string, string>()
let lookedAt = 0, line = Promise.resolve(), waits = false, noRoom: Awaited<ReturnType<typeof bringHere>> = null

function tellOthers(keep: Keep | null) {
  const left = keeper.ids()
  if (left.length) saveLink({ share: { turn: randomUUID(), keep, left } })
  void share(true)
}
export const share = (look = false) => (line = line.then(() => shareNow(look)).catch(err => console.error('[supabase] other workspaces:', err)))
async function shareNow(look: boolean) {
  const l = link(), to = access(), renew = renewKey(), stuck = !!l && (!to || !renew || (!!live.trouble && !PASSES.includes(live.trouble))), due = look || Date.now() - lookedAt > LOOK
  if (duty.asleep() || duty.closing) return
  await removeGone()
  if ((l && !stuck && (live.trouble || (l.functions ?? VERSION) < VERSION))) return
  if (due) { told.clear(); lookedAt = Date.now() }
  const shared: Shared | null = l && !stuck ? { ref: l.ref, name: l.name, organization: l.organization, region: l.region, key: to!.key, renew: renew! } : null, word: FromFirst = stuck ? 'waits' : shared, said = JSON.stringify(word)
  const say = (id: string, what: FromFirst) => ask(id, 'supabase', what, 120_000)
  await Promise.all(keeper.ids().map(async id => {
    const order = shared && l!.share?.left.includes(id) ? { turn: l!.share.turn, keep: l!.share.keep } : null
    if (!order && told.get(id) === said) return
    try { await say(id, order ? { ...shared!, ...order } : word) } catch (err) { return console.error(`[supabase] workspace ${id}:`, (err as Error).message) }
    told.set(id, said)
    const now = link()?.share
    if (order && now?.turn === order.turn) saveLink({ share: { ...now, left: now.left.filter(x => x !== id) } })
  }))
  if (!due || !shared) return
  const there = await rpc<{ id: string; name: string | null }[]>(to!, 'sync_workspaces', {})
  const before = JSON.stringify(noRoom)
  noRoom = await bringHere(there.filter(w => isWorkspaceId(w.id)), id => say(id, { ...shared, keep: 'theirs' }))
  if (JSON.stringify(noRoom) !== before) changed('supabase', 'connections')
}

export async function makeRoom(id: string) {
  const to = access(), secret = renewKey()
  if (!to || !secret) throw new AppError('Supabase needs something first. Look at its card under Data and backup, then add the workspace once more.', { status: 409, code: 'supabase' })
  try { await rpc(to, 'sync_renew', { secret, sql: wholeSetup(undefined, id) }) } catch (err) { throw err instanceof SupabaseError ? plain(err) : err }
}
export async function isUsed(): Promise<boolean | null> {
  if (!link()) return false
  await syncNow().catch(() => {})
  const l = link()
  return !l || l.apart ? false : live.trouble || l.phase !== 'live' ? null : true
}
export const deadPlaces = () => getSetting<Left[]>(DEAD) ?? [], placeLeft = () => getSetting<Left>(LEFT)
export async function assertAnswers() {
  const to = access(), l = link(), wrong = wrongHere()
  if (!l) return null
  if (!to || wrong || l.phase === 'down') throw new AppError(`Supabase needs something in the first workspace, before one can be deleted. ${wrong?.message ?? 'It is still being copied to this computer. Try again in a few minutes.'}`, { status: 409, code: 'supabase' })
  try { await rpc<About>(to, 'sync_about', undefined) } catch (err) { throw err instanceof SupabaseError ? plain(err) : err }
  return to
}
export async function emptyPlace(id: string) {
  const to = await assertAnswers()
  if (to) await clearPlace({ ...to, workspace: id })
}
async function removeFiles(there: Access) { for (let names; (names = (await listObjects(there, 0)).map(o => o.name)).length;) await removeObjects(there, names) }
export async function removeLateFiles(id: string) {
  const to = access(), there = to && { ...to, workspace: id }
  if (there && !(await rpc<About>(there, 'sync_about', undefined)).rows) await removeFiles(there)
}
async function clearPlace(there: Access) {
  try {
    await removeFiles(there)
    await rpc(there, 'sync_reset', {})
  } catch (err) { if (!(err instanceof SupabaseError)) throw err; if (err.kind !== 'tables') throw plain(err) }
}
export async function follow(word: FromFirst) {
  if (connecting) throw new AppError('It is being connected already', { status: 409, code: 'busy' })
  connecting = true
  try { await followNow(word) } finally { connecting = false }
}
async function followNow(word: FromFirst) {
  if (waits !== (word === 'waits')) { waits = !waits; changed('supabase') }
  if (word === 'waits') return
  if (link() && link()!.ref !== word?.ref) await leave()
  if (!word) return
  const l = link(), to = { ref: word.ref, key: word.key }
  if (renewKey() !== word.renew) setSecret(RENEW, word.renew)
  if (l && access()?.key !== word.key) { setSecret(SECRET, word.key); forgetLive() }
  if (l && live.trouble !== 'tables' && (!word.turn || word.turn === l.turn)) return
  const look = () => rpc<About>(to, 'sync_about', undefined).catch(err => { if (err instanceof SupabaseError && err.kind === 'tables') return null; throw err })
  let about = await look()
  if (!about || about.version < VERSION + Number(!!l)) { await rpc(to, 'sync_renew', { secret: word.renew, sql: wholeSetup() }); about = await look() }
  if (!about) throw new SupabaseError('tables', 'The tables of this workspace are not there')
  const keep = about.rows ? word.keep : 'mine', turn = word.turn ?? l?.turn
  if (l && !l.apart && l.epoch === about.epoch) { saveLink({ check: true, turn }); forgetLive(); syncNow().catch(err => console.error('[supabase]', err)) }
  else if (keep) await begin(to, word, keep, turn)
  else if (l) saveLink({ apart: l.apart ?? 'replaced', mine: false, turn })
  else {
    setSecret(SECRET, to.key)
    setLink({ ref: word.ref, name: word.name, organization: word.organization, region: word.region, device: randomUUID(), epoch: about.epoch, after: 0, pushNo: 0, offset: 0, phase: 'live', total: 0, mine: false, alone: false, apart: 'unsure', turn })
    resetDuty()
  }
  changed('supabase', 'connections')
}

/** `yes` false takes the wish back. */
export async function workOnThis(yes: boolean): Promise<SupabaseStatus> {
  if (live.trouble === 'outdated') throw new AppError('Update the CRM on this computer first')
  if (!WORKSPACE) for (const id of keeper.ids()) ask(id, 'supabase-work', { here: yes }, 60_000).catch(err => console.error(`[supabase] workspace ${id}:`, err.message))
  if (!link()) workHere()
  else { want(yes); await syncNow().catch(err => console.error('[supabase]', err)) }
  return status()
}
export async function syncByHand(): Promise<SupabaseStatus> { if (!WORKSPACE) void share(true); live.misses = live.failedAt = 0; await syncNow().catch(err => console.error('[supabase]', err)); return status() }

// ---- How it is going ----

/** Whether nothing that other computers changed is missing here. */
export const inStep = () => !link() || Date.now() - (live.lastSyncAt ?? 0) < 5 * 60_000

function problem(): SupabaseStatus['problem'] {
  const wrong = wrongHere()
  if (!wrong && link() && noRoom) return { fix: null, quiet: true, message: `${new Intl.ListFormat('en').format(noRoom.names)} ${noRoom.names.length > 1 ? 'were' : 'was'} made on another computer and cannot come online yet. ${noRoom.why} Then ${noRoom.names.length > 1 ? 'they come by themselves' : 'it comes by itself'}.` }
  if (!WORKSPACE || (wrong && wrong.fix !== 'token')) return wrong
  if (wrong && !waits && live.trouble === 'tables') return { fix: null, quiet: true, message: 'The tables of this workspace are not in Supabase any more. They are made again from what is on this computer. This takes a few minutes.' }
  return wrong || (waits && !link()) ? { fix: 'first', message: 'All workspaces share one Supabase, and it needs something in the first workspace. Until then nothing is kept in step here, and nothing is lost.' } : null
}
function wrongHere(): SupabaseStatus['problem'] {
  const l = link()
  if (!l) return null
  if (l.apart) return { fix: 'choose', message: l.apart === 'unsure' ? 'There is data of this workspace in Supabase already, and only you know which one is right. Nothing is kept in step, sent or run here until you choose which data to go on with.' : l.apart === 'replaced' ? 'Another computer put its own data in this project, so nothing is kept in step here any more. Choose which data to go on with.' : 'This computer and Supabase no longer fit together. One of them was set back to an earlier day, so nothing is kept in step until you choose which data to go on with.' }
  if (!access()) return { fix: 'token', message: 'The saved key for Supabase cannot be read any more. Paste a new token.' }
  const url = dashboard(l.ref)
  switch (live.trouble ?? (!WORKSPACE && !renewKey() && keeper.ids().length ? 'old' : null)) {
    case 'paused': return { fix: 'open', url, message: 'Your Supabase project is paused. Free projects pause after a week without use. Open it and choose Resume project, and everything goes on by itself.' }
    case 'restricted': return { fix: 'open', url: 'https://supabase.com/dashboard/org/_/usage', message: 'Supabase has limited this project, because it went over its plan or a bill is open.' }
    case 'full': return { fix: 'open', url, message: 'Your Supabase project is full, so nothing new can be saved there. The free plan holds 500 MB.' }
    case 'key': return { fix: 'token', message: 'Supabase does not accept the saved key any more. Paste a new token.' }
    case 'tables': return { fix: 'token', message: 'The CRM\'s tables are not in this project any more. Paste a token and they are made again from what is on this computer.' }
    case 'hidden': return { fix: 'token', message: 'The Data API of this project no longer answers for the CRM\'s tables. Paste a token and the CRM switches it back on.' }
    case 'old': return { fix: 'token', message: 'This version of the CRM needs a small addition in Supabase. Paste a token once, and later updates do it by themselves. Until then nothing is kept in step, and nothing is lost.' }
    case 'outdated': return { fix: 'update', command: UPDATE, message: `Update the CRM on this computer. Another one already uses a newer version, so this one no longer syncs, sends or runs automations. What you change here is kept and goes up after the update. ${HOW}` }
    case 'stuck': return { fix: null, message: `The data in Supabase could not be brought up to this version of the CRM yet, so nothing is kept in step for now. Nothing is lost, ${REST()}. The CRM tries again every hour, or right away with "Sync now".` }
    case 'no_room': return { fix: null, message: `The disk of this computer is full, so nothing is kept in step with Supabase for now. Make some room, then choose "Sync now". Nothing is lost, ${REST()}.` }
    case 'unknown_host': return { fix: 'open', url: 'https://supabase.com/dashboard/projects', message: 'This project cannot be found. It may have been deleted. Your data is still on this computer.' }
    case 'busy': case 'slow': case 'failed': return live.misses > 2 ? { fix: null, quiet: true, message: 'Supabase does not answer properly right now. The CRM keeps trying, and nothing is lost.' } : null
    default: return isWaitedFor() ? { fix: 'update', command: UPDATE, message: `Update the CRM on this computer too. Another one has a newer version and waits for this one, because it does the sending. ${HOW}` } : waitsForOther()
  }
}
/** By itself a computer works on. With others around, whoever sends has to know what they sent. */
const REST = () => (duty.mine() ? 'and everything here works' : 'but messages and automations wait until then')
/** The one that does the sending has not finished its part, and this one cannot or must not do that by itself. */
function waitsForOther(): SupabaseStatus['problem'] {
  const missing = missingHere(), other = theHolder()?.name
  if (!live.update || link()!.mine || !other) return null
  if (workState() === 'nobody') return { fix: 'other', message: `${other} has a part of this update to do, and was not heard from for a while. Start the CRM there, and update it if it still has the older version. If you do not use that computer any more, choose "Run it on this computer".` }
  if (!holderIsOlder() || !missing.length) return null
  return { fix: 'other', message: `Update the CRM on ${other} too. It does the sending, and ${new Intl.ListFormat('en').format(missing)} ${missing.length > 1 || missing[0].endsWith('s') ? 'are' : 'is'} not connected on this computer. Until then, what you change or send here waits.` }
}
/** The one step that updates it: with git when the folder came that way, a new download, or by itself in the desktop app. */
const UPDATE = fs.existsSync(path.join(ROOT, '.git')) ? 'git pull' : undefined
const HOW = process.env.CRM_APP ? 'Go to Settings > Data and click "Check for updates".' : UPDATE ? 'Run "git pull" in the folder of the CRM, then close the CRM and start it again.' : 'Download the new version, move your data folder into it, and start the CRM from there.'
/** What is going on while Supabase is not at this version yet. Nobody hears of it when it is over within a moment. */
function updating(): SupabaseStatus['update'] {
  if (!live.update || live.trouble || Date.now() - live.update.since < 2_000 || waitsForOther()) return null
  const other = theHolder()?.name ?? 'Another computer'
  if (live.update.share !== null) return { text: 'Bringing Supabase up to date', share: live.update.share }
  if (!holderIsOlder()) return { text: link()!.mine ? 'Bringing Supabase up to date' : `${other} is bringing Supabase up to date`, share: null }
  return { text: `Waiting for ${other} to finish what it is doing`, share: null }
}

const KINDS: Record<string, string> = {
  companies: 'Company', contacts: 'Contact', opportunities: 'Opportunity', messages: 'Message', notes: 'Note', tasks: 'Task', appointments: 'Appointment', calendars: 'Calendar', tags: 'Tag', custom_fields: 'Field', custom_values: 'Custom value', settings: 'Setting',
  templates: 'Template', workflows: 'Automation', workflow_people: 'Person in an automation', agents: 'Agent', dashboards: 'Dashboard', knowledge: 'Knowledge', files: 'File', smart_lists: 'List', pipelines: 'Pipeline', stages: 'Stage', mailboxes: 'Mailbox',
}
const kindOf = (table: string) => KINDS[table] ?? table.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())
const nameOf = (r: Wire) => String([r.first_name, r.last_name].filter(Boolean).join(' ') || r.name || r.title || r.subject || r.email || r.value || r.body || r.key || '').slice(0, 120)
const LINKS: Record<string, (r: Wire) => string> = { contacts: r => `/contacts/${r.id}`, companies: r => `/companies/${r.id}`, opportunities: r => `/opportunities?open=${r.id}`, tasks: r => `/tasks?open=${r.id}`, notes: r => (r.contact_id ? `/contacts/${r.contact_id}` : ''), workflows: r => `/workflows/${r.id}`, agents: r => `/agents/${r.id}` }

export function status(): SupabaseStatus {
  const l = link(), held = l ? sqlite.prepare('select tbl, pk, max(error) error from sync_log where held_until is not null and error is not null group by tbl, pk limit 20').all() as { tbl: string; pk: string; error: string }[] : [], who = theHolder(), left = l ? waiting() : 0, guest = !!WORKSPACE && (currentActor().by ?? FIRST_ID) !== FIRST_ID
  return {
    project: l && { ref: l.ref, name: guest ? 'Supabase' : l.name, organization: guest ? '' : l.organization, schema: SCHEMA, tablesUrl: dashboard(l.ref, `/editor?schema=${SCHEMA}`) },
    phase: l?.phase ?? null,
    progress: l?.phase === 'up' ? { done: Math.max(0, l.total - left), total: l.total } : l?.phase === 'down' ? { done: Math.min(live.arrived, l.total), total: l.total } : null,
    update: updating(), lastSyncAt: live.lastSyncAt, waiting: left, offline: live.trouble === 'offline', problem: problem(),
    refused: held.map(h => {
      const t = tableOf.get(h.tbl), row = t && withDeleted(() => sqlite.prepare(`select * from "${t.name}" where ${t.pk.map(c => `"${c}" = @${c}`).join(' and ')}`).get(partsOf(t, h.pk))) as Wire | undefined
      return { table: kindOf(h.tbl), name: row ? nameOf(row) : '', error: h.error }
    }),
    files: l ? { waiting: filesWaiting(), tooBig: filesTooBig() } : { waiting: 0, tooBig: [] },
    conflicts: l ? db.select().from(syncConflicts).orderBy(desc(syncConflicts.createdAt)).limit(20).all().map(c => ({ id: c.id, kind: kindOf(c.tbl), name: nameOf(c.lost), why: c.why, at: c.createdAt, link: LINKS[c.tbl]?.(c.lost) || null })) : [],
    work: { state: workState(), computer: who?.name ?? null, seenAt: who?.seenAt ?? null, missing: missingHere(), unsure: who?.unsure ?? false, alone: l?.alone ?? true },
    thisComputer: thisComputer(), tokenUrl: TOKEN_PAGE,
  }
}
