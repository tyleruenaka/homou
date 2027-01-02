import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm'
import type { ApprovalView } from '../../shared/ai.ts'
import { FIRST_ID } from '../../shared/team.ts'
import type { AiRun, Approval } from '../../shared/types.ts'
import { sells } from '../../shared/widget.ts'
import { agents, aiRuns, approvals, conversations, db, hiddenFrom, messages, notifications, withDeleted, workflowLogs, workflowRuns, workflows } from '../db/index.ts'
import { asCrm, changed, currentActor, emit, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { formatPhone } from '../lib/phone.ts'
import { toolLacks } from '../lib/rights.ts'
import { getSetting } from '../lib/settings.ts'
import { markSeen, notify } from '../services/activity.ts'
import { contactsById, getContact } from '../services/contacts.ts'
import { getActiveLock, sayLocked } from '../services/locks.ts'
import { mailboxEmails } from '../services/mailboxes.ts'
import { assertToolMaySend, type SendInput } from '../services/messages.ts'
import { acting, alone, eyesOf, isHere, nameOf, team } from '../services/members.ts'
import { ai } from '../lib/ai-hooks.ts'
import { findTool, getTool, parseArgs, toMs } from './all-tools.ts'
import { assertMay, useAs } from './use-as.ts'
import { inTheirName } from './whose.ts'

/** `runId` is an AI run. A workflow step leaves it out and keeps the approval id itself. */
export type ApprovalInput = { tool: string; args: Record<string, unknown>; title: string; contactId?: string | null; agentId?: string | null; runId?: string | null; /** Whom it asks. Left out: whoever may decide. */ askedId?: string | null }

/** Holds a tool call for a yes. Deciding it emits 'approval.decided' with { approvalId, status, result }. */
export function requestApproval(input: ApprovalInput): Approval {
  getTool(input.tool)
  const row = db.insert(approvals).values(input).returning().get()
  // A newer message from the same agent to the same person takes the place of one nobody has answered yet. Other requests only when they are the same.
  if (row.agentId && row.contactId && row.runId) {
    const older = db.select().from(approvals).where(and(eq(approvals.status, 'pending'), eq(approvals.agentId, row.agentId), eq(approvals.contactId, row.contactId), eq(approvals.tool, row.tool), ne(approvals.runId, row.runId))).all().filter(a => ['send_sms', 'send_email'].includes(a.tool) || JSON.stringify(a.args) === JSON.stringify(row.args))
    for (const a of older) if (claim(a.id, 'expired')) settle(a, 'expired', 'Replaced by a newer draft')
  }
  // Ask AI asks in its own panel. For the rest, one line in the bell covers what comes in close together.
  if (row.agentId || !row.runId) {
    const whose = sql<string>`coalesce(${notifications.memberId}, ${FIRST_ID})`, heard = db.select({ id: whose }).from(notifications).where(and(eq(notifications.link, REVIEW), isNull(notifications.readAt), gte(notifications.createdAt, Date.now() - 10 * 60_000))).all().map(n => n.id)
    const all = alone() ? [] : team().filter(p => isHere(p)), one = all.filter(p => p.id === row.askedId && !(row.contactId && hiddenFrom([row.contactId], eyesOf(p)))), to = (one.length ? one : all.filter(p => !toolLacks(p, row.tool, row.args))).map(p => p.id).filter(id => !heard.includes(id))
    if (alone() ? !heard.length : to.length) notify('Your OK is needed', { body: row.title, link: REVIEW, kind: 'question', to, about: row.contactId })
  }
  changed('approvals', 'agents')
  return row
}

export function stageApproval(input: { tool: string; input?: Record<string, unknown>; args?: Record<string, unknown>; contactId?: string | null }): ApprovalView {
  const tool = getTool(input.tool)
  if (tool.risk === 'read') throw new AppError(`"${tool.label}" only looks something up, so nobody has to say yes to it`)
  const raw = { ...(input.args ?? input.input ?? {}) }
  if (input.contactId && raw.contactId === undefined && 'contactId' in tool.input.shape) raw.contactId = input.contactId
  const args = parseArgs(tool, raw)
  const contactId = typeof args.contactId === 'string' ? args.contactId : null
  if (contactId) getContact(contactId)
  assertMay(tool, args)
  const row = requestApproval({ tool: tool.name, args, title: tool.title(args), contactId, askedId: currentActor().by ?? null })
  return approvalView(row.id)
}
const REVIEW = '/review'

export function listApprovals(status?: string, limit = 200): ApprovalView[] {
  const rows = db.select().from(approvals).where(status ? eq(approvals.status, status as Approval['status']) : undefined).orderBy(desc(approvals.createdAt)).limit(limit).all()
  return views(rows)
}
export const pendingCount = () => db.select({ n: sql<number>`count(*)` }).from(approvals).where(eq(approvals.status, 'pending')).get()!.n
const get = (id: string) => { const row = db.select().from(approvals).where(eq(approvals.id, id)).get(); if (!row) throw notFound('Approval'); return row }
export const approvalView = (id: string) => views([get(id)])[0]
/** The workflow runs that asked, by approval. The step wrote the approval down in its log when it started to wait. */
function askers(ids: string[]) {
  const asked = sql<string>`json_extract(${workflowLogs.output}, '$.approvalId')`
  return new Map((ids.length ? db.select({ asked, runId: workflowRuns.id, workflowId: workflows.id, name: workflows.name, trigger: workflowRuns.trigger, startedAt: workflowRuns.createdAt }).from(workflowLogs).innerJoin(workflowRuns, eq(workflowRuns.id, workflowLogs.runId)).innerJoin(workflows, eq(workflows.id, workflowRuns.workflowId))
    .where(and(eq(workflowLogs.status, 'waiting'), inArray(workflowLogs.type, ['send_sms', 'send_email']), inArray(asked, ids))).all() : []).map(r => [r.asked, r]))
}
/** For the card: who a message goes out from, where that is settled already. Nothing while you work alone. */
function goesFrom(a: Approval, asker: string | null | undefined): string | null {
  const { as, mailboxId, fromNumbers } = a.args as { as?: { kind: string; id?: string }; mailboxId?: string; fromNumbers?: string[] }, way = mailboxId ? mailboxEmails().get(mailboxId) ?? null : fromNumbers?.length === 1 ? formatPhone(fromNumbers[0]) : null
  const who = as?.kind === 'member' ? nameOf(as.id ?? null) : asker ? nameOf(asker) : ''
  return way ? [who, way].filter(Boolean).join(', ') : null
}
/** What somebody else, the owner included, has sent this person since then. Two answers to one question look careless. */
export const sentSince = (contactId: string, since: number, exceptRunId: string) => db.select({ body: messages.body }).from(messages)
  .where(and(eq(messages.contactId, contactId), eq(messages.direction, 'out'), inArray(messages.channel, ['sms', 'email']), inArray(messages.status, ['queued', 'sending', 'sent', 'delivered']), gte(messages.createdAt, since), sql`${messages.runId} is not ${exceptRunId}`)).orderBy(desc(messages.createdAt)).limit(1).get()?.body ?? null
function views(rows: Approval[]): ApprovalView[] {
  const people = [...new Set(rows.flatMap(a => a.contactId ?? []))]
  const names = contactsById(people)
  const inbound = new Map((people.length ? db.select({ id: conversations.contactId, at: conversations.lastInboundAt }).from(conversations).where(inArray(conversations.contactId, people)).all() : []).map(c => [c.id, c.at ?? 0]))
  const bots = new Map(db.select({ id: agents.id, name: agents.name }).from(agents).all().map(a => [a.id, a.name]))
  const from = askers(rows.filter(a => !a.runId && !a.agentId).map(a => a.id)), solo = alone(), me = acting()
  const titleNow = (a: Approval) => { if (a.status !== 'pending' || a.runId || a.agentId || from.has(a.id)) return a.title; try { return findTool(a.tool)?.title(a.args) ?? a.title } catch { return a.title } }
  return rows.map(a => {
    const tool = findTool(a.tool), risk = tool?.risk ?? 'write', asker = from.get(a.id)
    // An agent, or a workflow that answers a message, began before it asked. What went out in between was not in its draft either.
    const since = () => (a.runId ? db.select({ at: aiRuns.createdAt }).from(aiRuns).where(eq(aiRuns.id, a.runId)).get()?.at : asker?.trigger.type === 'customer_replied' ? asker.startedAt : null) ?? a.createdAt
    return {
      ...a, title: titleNow(a), toolLabel: tool?.label ?? a.tool, risk, contactName: names.get(a.contactId ?? '')?.name ?? null, agentName: bots.get(a.agentId ?? '') ?? null,
      stale: a.status === 'pending' && risk === 'outbound' && (inbound.get(a.contactId ?? '') ?? 0) > a.createdAt,
      sentSince: a.status === 'pending' && risk === 'outbound' && a.contactId ? sentSince(a.contactId, since(), a.runId ?? asker?.runId ?? '') : null,
      may: !me || !toolLacks(me, a.tool, a.args), from: solo || risk !== 'outbound' ? null : goesFrom(a, a.runId && !a.agentId ? db.select({ id: aiRuns.memberId }).from(aiRuns).where(eq(aiRuns.id, a.runId)).get()?.id : null),
      workflow: asker ? { id: asker.workflowId, name: asker.name, runId: asker.runId } : null,
    }
  })
}

export function editApproval(id: string, args: Record<string, unknown>): ApprovalView {
  const before = get(id), tool = getTool(before.tool)
  const next = parseArgs(tool, { ...before.args, ...args })
  // Who it goes to was what the owner is looking at, so an edit cannot quietly point it at someone else.
  if (before.contactId && next.contactId !== before.args.contactId) throw new AppError('The contact cannot be changed. Deny this and send a new one instead.')
  // The formatted version still says the old words.
  if (args.body !== undefined && args.html === undefined) delete next.html
  // An automation chose the mailbox or numbers, the thread and what to count. Those are not part of what the tool takes from AI.
  for (const k of ['mailboxId', 'fromNumbers', 'as', 'memberId', 'threadId', 'origin', 'within']) if (before.args[k] !== undefined) next[k] = before.args[k]
  const { changes } = db.update(approvals).set({ args: next, title: runAs({ ...currentActor(), project: next.within as string | undefined }, () => tool.title(next)) }).where(and(eq(approvals.id, id), eq(approvals.status, 'pending'))).run()
  if (!changes) throw new AppError('This was already decided', { status: 409, code: 'decided' })
  changed('approvals')
  return approvalView(id)
}

export const heldKey = (runId: string) => `ai_held:${runId}`
/** Moves it out of pending in one step, so only the first of two clicks ever gets to act on it. */
const claim = (id: string, status: Approval['status'], decidedId: string | null = null) => db.update(approvals).set({ status, decidedAt: Date.now(), decidedId }).where(and(eq(approvals.id, id), eq(approvals.status, 'pending'))).run().changes > 0

/** In whose name what it asks for is done: whoever asked for it in a chat or started the agent by hand, and not whoever says yes. Null: an agent or an automation by itself. */
function askerOf(a: Approval): string | null {
  const run = a.runId ? asCrm(() => db.select({ memberId: aiRuns.memberId, agentId: aiRuns.agentId }).from(aiRuns).where(eq(aiRuns.id, a.runId!)).get()) : null
  if (run) return run.memberId ?? (run.agentId || alone() ? null : FIRST_ID)
  return a.agentId || asCrm(() => askers([a.id])).size ? null : a.askedId ?? (alone() ? null : FIRST_ID)
}
/** A yes needs what doing it by hand would need. It is then done in the name of whoever asked, so a list of two people does not become everybody because an admin sees more. */
export async function approve(id: string, opts: { always?: boolean } = {}): Promise<ApprovalView> {
  let a = get(id)
  const tool = getTool(a.tool)
  if (a.status === 'pending') assertMay(tool, a.args)
  const sends = ['send_sms', 'send_email'].includes(a.tool), lock = a.status === 'pending' && sends ? getActiveLock(String(a.args.contactId)) : null
  if (lock) throw new AppError(`This contact is ${sayLocked(lock)}. The draft stays here, so you can say yes after that or once they are unlocked.`, { status: 409, code: 'lease_held' })
  if (a.status === 'pending' && sends && currentActor().token) assertToolMaySend({ ...a.args as SendInput, offer: !!a.args.offer || sells(String(a.args.body)) }, a.tool === 'send_sms' ? 'sms' : 'email')
  // The time it was planned for went by while it waited, so a yes means now.
  if (a.status === 'pending' && a.args.scheduledAt && toMs(String(a.args.scheduledAt)) < Date.now()) { editApproval(id, { scheduledAt: undefined }); a = get(id) }
  if (opts.always) {
    if (tool.risk === 'destructive') throw new AppError('Deleting always needs your yes')
    if (!a.agentId) throw new AppError('Only an agent can be allowed to do this by itself')
  }
  if (!claim(id, 'approved', currentActor().by)) return approvalView(id)
  if (opts.always) {
    const agent = db.select().from(agents).where(eq(agents.id, a.agentId!)).get()!
    db.update(agents).set({ tools: [...agent.tools.filter(t => t.name !== a.tool), { name: a.tool, mode: 'auto' }] }).where(eq(agents.id, agent.id)).run()
  }
  if (a.tool === 'delete_record' && a.args.type === 'contact') a = keepHistory(a, String(a.args.id))
  let status: Approval['status'] = 'approved', result: string
  // The message gets the id of the yes, so an answer you approved can be told from one that went out by itself.
  const args = sends ? { ...a.args, id } : a.args
  const runId = a.runId ?? asCrm(() => askers([id])).get(id)?.runId
  try { result = await inTheirName(askerOf(a), false, () => runAs({ actor: a.runId || a.agentId ? 'agent' : 'workflow', runId, depth: 1, project: a.args.within as string | undefined, ...(a.agentId && !getSetting<{ byHand?: boolean }>(heldKey(a.runId!))?.byHand && { alone: false }) }, () => useAs(tool, args, { agentId: a.agentId, runId: a.runId }))) }
  catch (err) { status = 'failed'; result = err instanceof Error ? err.message : String(err) }
  settle(a, status, result)
  return approvalView(id)
}
/** Call before deleting contacts. A chat that waits for a yes about one of them would otherwise wait forever. `onlyInChats`: what an agent asked while it worked on one of them is deleted along, and can come back. */
export function closeQuestionsAbout(contactIds: string[], onlyInChats = false) {
  const gone = new Set(contactIds)
  for (const a of db.select().from(approvals).where(and(eq(approvals.status, 'pending'), isNotNull(approvals.runId))).all()) {
    if (!a.contactId || !gone.has(a.contactId)) continue
    if (onlyInChats && gone.has(db.select({ id: aiRuns.contactId }).from(aiRuns).where(eq(aiRuns.id, a.runId!)).get()?.id ?? '')) continue
    withdraw(a.id, 'The contact was deleted')
    db.update(approvals).set({ contactId: null }).where(eq(approvals.id, a.id)).run()
  }
}
/** Everything filed under a contact goes with it. The request to delete them, the chat it came from and what else that chat was asking should not. */
function keepHistory(a: Approval, contactId: string): Approval {
  const thread = a.runId && db.select({ id: aiRuns.threadId }).from(aiRuns).where(eq(aiRuns.id, a.runId)).get()?.id
  if (a.runId) db.update(aiRuns).set({ contactId: null }).where(and(eq(aiRuns.contactId, contactId), or(eq(aiRuns.id, a.runId), thread ? eq(aiRuns.threadId, thread) : undefined))).run()
  closeQuestionsAbout([contactId])
  return a.contactId === contactId ? db.update(approvals).set({ contactId: null }).where(eq(approvals.id, a.id)).returning().get() : a
}
export function deny(id: string): ApprovalView {
  const a = get(id)
  if (claim(id, 'denied', currentActor().by)) settle(a, 'denied', 'You said no')
  return approvalView(id)
}
/** Takes back a question nobody needs to answer any more. */
export function withdraw(id: string, why: string) { if (claim(id, 'expired')) settle(get(id), 'expired', why) }
ai.withdraw = withdraw
ai.closeQuestionsAbout = closeQuestionsAbout
const WEEK = 7 * 86_400_000
export function expireApprovals(now = Date.now()) {
  for (const a of db.select().from(approvals).where(and(eq(approvals.status, 'pending'), lt(approvals.createdAt, now - WEEK))).all()) if (claim(a.id, 'expired')) settle(a, 'expired', 'Nobody answered for 7 days')
}
/** Said yes to, but the CRM closed before the result was saved. It may or may not have gone out, so it is never tried again by itself. */
export function failHalfDone() {
  for (const a of db.select().from(approvals).where(and(eq(approvals.status, 'approved'), isNull(approvals.result))).all()) settle(a, 'failed', 'The CRM closed while this was being done. Check whether it went through before you try again.')
}
/** Records what came of it, on the approval and on the run that asked, and tells whoever is waiting. */
function settle(a: Approval, status: Approval['status'], result: string) {
  db.update(approvals).set({ status, result }).where(eq(approvals.id, a.id)).run()
  const run: AiRun | undefined = a.runId ? withDeleted(() => db.select().from(aiRuns).where(eq(aiRuns.id, a.runId!)).get()) : undefined
  if (run) db.update(aiRuns).set({ steps: run.steps.map(s => (s.type === 'tool' && s.approvalId === a.id ? { ...s, label: a.title, input: a.args, status: status === 'approved' ? 'done' as const : 'failed' as const, result } : s)) }).where(eq(aiRuns.id, run.id)).run()
  if (!asCrm(pendingCount)) markSeen(REVIEW, true)
  emit('approval.decided', { contactId: a.contactId, data: { approvalId: a.id, status, result } })
  changed('approvals', 'agents', 'ai-runs')
}
