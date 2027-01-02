import { isDeepStrictEqual } from 'node:util'
import { and, eq, gte, inArray, notInArray, sql, type SQL } from 'drizzle-orm'
import type { Effort, ModelChoice } from '../../shared/models.ts'
import { FIRST_ID } from '../../shared/team.ts'
import type { AgentToolSetting, AiRun, AiStep } from '../../shared/types.ts'
import { sells } from '../../shared/widget.ts'
import { agents, aiRuns, approvals, companies, db, messages, withDeleted } from '../db/index.ts'
import { asCrm, changed, currentActor, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { normalizeEmail, normalizePhone } from '../lib/phone.ts'
import { toolLacks } from '../lib/rights.ts'
import { getSetting, removeSetting, setSetting } from '../lib/settings.ts'
import { getAppointment } from '../services/calendars.ts'
import { heldBack } from '../services/consent.ts'
import { findContact } from '../services/contacts.ts'
import { listMessages } from '../services/conversations.ts'
import { namesCode } from '../services/knowledge.ts'
import { getActiveLock, sayLocked } from '../services/locks.ts'
import { alone, can, memberOf, noRight } from '../services/members.ts'
import { missingForAi } from '../services/needs.ts'
import { neverEmail } from '../services/never-email.ts'
import { getOpportunity } from '../services/opportunities.ts'
import { groupsInUse } from '../services/projects.ts'
import { speakerFor } from '../services/speaker.ts'
import { getTask } from '../services/tasks.ts'
import { hasSecret } from '../providers/github.ts'
import { ai } from '../lib/ai-hooks.ts'
import { modelFiles } from './attach.ts'
import { deny, failHalfDone, heldKey, requestApproval, sentSince } from './approvals.ts'
import { addUsage, aiSettings, assertReady, assertWithinCap, callModel, saveRun } from './client.ts'
import { isBest } from './companies.ts'
import { conversationText } from './context.ts'
import { findTool, getTool, parseArgs, TOOLS, type Tool } from './all-tools.ts'
import { shareableFiles } from './tools-knowledge.ts'
import { assertMay, selectedFor, useAs } from './use-as.ts'
import { FILTERS, GROUPS, inReach, manual, MINE, MORE, takesFilters, USE, WHOSE } from './toolbox.ts'
import { nowLine } from './voice.ts'
import { inTheirName, payerOf } from './whose.ts'

/** Everything a run with tools needs. Saved while it waits for a yes, so it can carry on days later or after a restart. */
export type Session = {
  runId: string
  agentId: string | null
  contactId: string | null
  /** Who asked, or who started the agent by hand. All of it goes on in their name, with what they may do and see by then. Null: an agent that works by itself, or there is no team. */
  by?: string | null
  project?: string | null
  /** An agent only: whose AI it runs on. Also a teammate's when it is theirs, or when their automation started it. */
  who?: string
  /** Started by an event or a workflow, so by something people outside can cause, and not by the owner. */
  outside: boolean
  /** Started by the owner with a click, so also for an agent that is off, and also while a plan limit lasts. */
  byHand?: boolean
  /** The agent was on when this started. A workflow can also use one that is off. */
  wasOn?: boolean
  /** How many automations deep this run is. What it does counts as one deeper. */
  depth: number
  test: boolean
  /** The agent's own choices per tool. Null is Ask AI, where the owner is right there. */
  tools: AgentToolSetting[] | null
  /** Ask AI only: the owner's own words asked for a change. */
  ownerAsked: boolean
  system: string
  prompt: string
  /** Pictures and PDFs the owner added to the chat. */
  fileIds?: string[]
  /** Which one it started with, so it carries on with the same after a yes. */
  model: ModelChoice
  effort?: Effort
  rush?: boolean
  maxSteps: number
  /** Ask AI only: what the chat is about. It starts with the tools for that, and can ask for the rest. */
  topics?: string[]
}
type Live = { onText?: (delta: string) => void; onStep?: (step: AiStep) => void }

// ---- What a run may do. Decided here, never left to the prompt ----

/** A question from before there was a team is the first person's. */
const askerOf = (s: Session) => s.by ?? (s.agentId || alone() ? null : FIRST_ID)
const payer = (s: Session) => s.who ?? (s.agentId ? payerOf(agentOf(s) ?? { memberId: null }, s.by) : askerOf(s) ?? FIRST_ID)
/** Days can lie between a question and its answer. Whoever left, or may not use AI any more, gets none. */
function assertStill(s: Session) {
  const who = memberOf(askerOf(s)), right = s.agentId ? 'automations' as const : 'ai' as const
  if (who?.status === 'active' && !can(who, right)) throw noRight(right)
  inTheirName(who?.id ?? null, false, () => {})
}
/** Nobody is offered what they may not use, so it is never asked for and there is no yes that nobody may give. */
const mayUse = (s: Session, t: Tool) => { const who = memberOf(askerOf(s)); return !who || !toolLacks(who, t.name, {}) }
const agentOf = (s: Session) => (s.agentId ? db.select().from(agents).where(eq(agents.id, s.agentId)).get() : undefined)
const MODES = ['off', 'ask', 'auto'] as const
const modeIn = (tools: AgentToolSetting[], t: Tool) => MODES.indexOf(tools.find(x => x.name === t.name)?.mode ?? (t.risk === 'read' ? 'auto' : 'off'))
/** The stricter of now and when the run started. Allowed more halfway, it could pass on details of other people that it has already seen. */
const modeOf = (s: Session, t: Tool) => MODES[Math.min(modeIn(s.tools!, t), modeIn(agentOf(s)?.tools ?? [], t))]
/** Google may email the person what is written in an appointment. */
const INVITES = ['book_appointment', 'update_appointment']
/** An agent that outsiders can start and that sends without a yes could be talked into passing on other people's details. It only gets to see the person it is about. */
const locked = (s: Session) => s.outside && !!s.contactId && s.tools!.some(x => x.mode === 'auto' && (findTool(x.name)?.risk === 'outbound' || INVITES.includes(x.name)))
const offered = (s: Session, t: Tool) => (!t.available || t.available(s.agentId)) && mayUse(s, t) && (!s.tools || (!t.ownerOnly && modeOf(s, t) !== 'off' && !(t.wide && locked(s))))

const SENDS_PER_DAY = 10
const count = (where: SQL | undefined) => db.select({ n: sql<number>`count(*)` }).from(messages).where(where).get()!.n
const sentToday = (contactId: string) => count(and(eq(messages.contactId, contactId), eq(messages.source, 'agent'), inArray(messages.channel, ['sms', 'email']), gte(messages.createdAt, Date.now() - 86_400_000)))

/** Everyone a call touches, also when it only names a task, a deal or an appointment. */
const about = (args: Record<string, any>) => [...(args.contactId ? [args.contactId] : []), ...(args.taskId ? [getTask(args.taskId).contactId] : []), ...(args.opportunityId ? [getOpportunity(args.opportunityId).contactId] : []), ...(args.appointmentId ? [getAppointment(args.appointmentId).contactId] : [])]
/** A change to the contact that would let the rest of the run get at someone else: their messages would go to another address, or another company would count as theirs. */
function opensDoor(s: Session, { email, phone, companyName }: Record<string, any>) {
  const c = findContact(s.contactId)
  if (!c) return false
  // The first address they give is fine. Only swapping it for another one can be repeated.
  if (locked(s) && ((email !== undefined && c.email && normalizeEmail(email) !== c.email) || (phone !== undefined && c.phone && normalizePhone(phone) !== c.phone))) return true
  if (!companyName || modeOf(s, getTool('update_company')) !== 'auto') return false
  const named = db.select({ id: companies.id }).from(companies).where(sql`lower(${companies.name}) = lower(${companyName.trim()})`).get()
  return !!named && named.id !== c.companyId
}
/** Words that belong inside the business: a key, a piece of code, or the name of a file in the code this agent can read. */
const leaks = (agentId: string, { subject = '', body = '', html = '' }: Record<string, any>) => { const text = `${subject}\n${body}\n${html}`; return hasSecret(text) || /```/.test(text) || namesCode(text, agentId) }
/** Whether a call runs now, waits for a yes, or is refused (the reason is for Claude to read). */
export function decide(s: Session, t: Tool, args: Record<string, any>): 'auto' | 'ask' | { no: string } {
  if (!offered(s, t)) return { no: 'This tool is turned off for this agent' }
  if (s.outside && s.contactId && (t.risk !== 'read' || locked(s)) && about(args).some(c => c !== s.contactId)) return { no: 'This run is about one contact. It cannot reach or change anyone else' }
  if (t.risk === 'read') return 'auto'
  if (s.outside && s.contactId && args.companyId && args.companyId !== findContact(s.contactId)?.companyId) return { no: 'This run is about one contact. It cannot change a company that is not theirs' }
  if (s.outside && t.risk === 'outbound' && args.contactId !== s.contactId) return { no: 'This run may only message the contact it is about' }
  if (s.agentId && args.fileIds?.some((f: string) => !shareableFiles(s.agentId!).includes(f))) return { no: 'You may only attach what is on your list of things to share. Get it with the share tool' }
  const lock = SENDS.includes(t.name) ? getActiveLock(args.contactId) : null
  if (lock) return { no: `This contact is ${sayLocked(lock)}, so no AI writes to them before that` }
  if (t.risk === 'destructive' || t.careful?.(args)) return 'ask'
  if (!s.tools) return t.risk === 'write' && (s.ownerAsked || t.light) ? 'auto' : 'ask'
  // Another agent may welcome whoever is new, so an outsider could have it write to a stranger.
  if (s.outside && (t.name === 'create_contact' || (t.name === 'update_contact' && opensDoor(s, args)))) return 'ask'
  // Two bots answering each other would never stop by themselves.
  if (t.risk === 'outbound' && (findContact(args.contactId)?.aiMode === 'off' || sentToday(args.contactId) >= SENDS_PER_DAY)) return 'ask'
  // Something else, such as a workflow that started on the same event, got there first. Whether they need both is for the owner to say.
  if (s.outside && SENDS.includes(t.name) && sentSince(args.contactId, runRow(s.runId).createdAt, s.runId)) return 'ask'
  if (s.agentId && SENDS.includes(t.name) && leaks(s.agentId, args)) return 'ask'
  // They did not agree to automated texts, or not to this kind, or are on the never-email list. What you said yes to is not automatic.
  if (t.name === 'send_sms' && heldBack(args.contactId, undefined, { offer: args.offer || sells(args.body) })) return 'ask'
  const to = t.name === 'send_email' && findContact(args.contactId)?.email
  if (to && neverEmail(args.contactId, to)) return 'ask'
  return modeOf(s, t) as 'auto' | 'ask'
}

/** Whether the owner's own words ask for something to be done, and not only for an answer. Anything it misses is just asked about first. */
const ASKS = /\b(add|archive|assign|block|book|build|cancel|change|clear|close|complete|create|design (?:a|an|the|my|our|me|us|this|it)|do it|enroll|fill|finish|fix|go ahead|improve|log|make|mark|merge|move|note|notify|ok|okay|pause|put|redesign|remind|remove|rename|reopen|repeat|reschedule|rewrite|save|schedule|set|shorten|snooze|star|start|stop|sure|switch|tag|take|translate|turn|unstar|untag|update|write|yes|yep)\b/i
/** With a team, things can also be given to somebody. */
const GIVES = /\b(give|hand|share|split|distribute)\b/i
const POLITE = String.raw`^\W*((and|also|so|ok|okay|hey|hi|please|now|then)\W+)*`
const REQUEST = new RegExp(String.raw`${POLITE}(can|could|would|will) you\b`, 'i')
const QUESTION = new RegExp(String.raw`${POLITE}((can|could|would|will) you (please |just |quickly |also )*|i('d| would)? (want|need|like|love) (you )?to )?(who|whose|what|whats|when|where|which|why|how|is|are|am|was|were|do (i|we|you|they)|does|did|has|have|should|(can|could|would|will|may) (i|we|he|she|it|they|there)|any\w*|got any|show|list|find|read|tell|give me|get me|pull up|let me know|(update|fill) (me|us)|remind me (who|what|when|where|which|why|how|if)|help me (understand|see|find|figure|decide)|i wonder|figure out|know|see|say|look|check|count|compare|explain|summari[sz]e)\b`, 'i')
/** A sentence that ends in a question mark is only an order when it starts like "Can you". */
export const asksForChange = (message: string, team = false) => (message.match(/[^\n]+?([.?!]+(?=\s|$)|$)/gm) ?? []).some(x => (ASKS.test(x) || (team && GIVES.test(x))) && !QUESTION.test(x) && (!/\?\W*$/.test(x) || REQUEST.test(x)))

const SENDS = ['send_sms', 'send_email']
/** What a run is sending or deleting at this moment. It is only written down once it is done. */
const underway = new Map<string, { tool: string; args: Record<string, unknown> }[]>()
/** Some models ask for the same thing twice, at once or again after a yes. To the same person with the same words it never happens twice in one run. */
function doneBefore(s: Session, t: Tool, args: Record<string, unknown>) {
  const read = (input: unknown) => { try { return parseArgs(t, { ...('contactId' in t.input.shape && { contactId: s.contactId }), ...(input as object) }) } catch { return null } }
  return !!underway.get(s.runId)?.some(x => x.tool === t.name && isDeepStrictEqual(x.args, args)) || runRow(s.runId).steps.some(x => x.type === 'tool' && x.name === t.name && x.status !== 'failed' && isDeepStrictEqual(read(x.input), args))
}
/** People should know when a machine writes to them. Said once per conversation, on messages nobody checked first. */
function disclose(t: Tool, args: Record<string, any>) {
  const line = aiSettings().disclosure.trim()
  if (!line || !SENDS.includes(t.name) || count(and(eq(messages.contactId, args.contactId), eq(messages.source, 'agent'), sql`instr(${messages.body}, ${line}) > 0`))) return args
  return {
    ...args, body: args.body && `${args.body}\n\n${line}`,
    ...(args.html ? { html: `${args.html}<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>` } : {}),
  }
}

/**
 * Who a message goes out from, when that is a teammate. It is settled when the yes is asked for: by the time it comes the contact may be somebody else's, and then it would
 * go out from another person than the card said.
 */
function spokenBy(s: Session, t: Tool, args: Record<string, any>, settle: boolean) {
  const as = agentOf(s)?.scope.sendAs, told = as && as.kind !== 'usual' ? { as } : {}
  if (!SENDS.includes(t.name) || alone()) return args
  // An agent has a choice of its own, which it makes when it sends.
  if (!settle || (s.agentId ? !told.as : !askerOf(s))) return { ...args, ...told }
  const from = speakerFor({ contactId: args.contactId, channel: t.name === 'send_sms' ? 'sms' : 'email', ...told })
  if ('skip' in from || 'nothing' in from) return { ...args, ...told }
  const who = !told.as ? null : from.memberId ? { as: { kind: 'member', id: from.memberId, otherwise: 'usual' } } : told.as.kind === 'member' ? told : null
  return { ...args, ...who, ...(from.mailboxId && { mailboxId: from.mailboxId }), ...(from.number && { fromNumbers: [from.number] }) }
}

const addStep = (s: Session, live: Live, step: AiStep) => {
  // Also when its contact was deleted while it worked, or this step would take the place of all the ones before.
  const run = withDeleted(() => db.select({ steps: aiRuns.steps }).from(aiRuns).where(eq(aiRuns.id, s.runId)).get())
  saveRun(s.runId, { steps: [...run?.steps ?? [], step] })
  live.onStep?.(step)
}
/** One tool call from Claude: checked, then done, held for a yes, or only described in a test. */
export async function useTool(s: Session, t: Tool, raw: unknown, live: Live = {}): Promise<{ text: string; failed?: boolean }> {
  const given = (raw ?? {}) as Record<string, any>, by = askerOf(s)
  let label = t.label
  const log = (status: 'done' | 'waiting' | 'failed', result: string, approvalId?: string) => {
    addStep(s, live, { type: 'tool', name: t.name, label, input: given, result: result.slice(0, 6000), status, ...(approvalId ? { approvalId } : {}), at: Date.now() })
    return { text: result, failed: status === 'failed' }
  }
  try {
    const args = parseArgs(t, locked(s) && 'contactId' in t.input.shape ? { contactId: s.contactId, ...given } : given)
    assertStill(s)
    // What it names has to be theirs to see. After that a change sees everything, so its title counts all that goes, and not only what they see of it.
    const project = selectedFor(s.project, args), within = <T>(fn: () => T) => runAs({ ...currentActor(), project }, fn)
    const verdict = inTheirName(by, t.risk === 'read', () => within(() => { assertMay(t, args); label = t.title(args); return decide(s, t, args) }))
    if (typeof verdict === 'object') return log('failed', verdict.no)
    if ((t.risk === 'outbound' || t.risk === 'destructive') && doneBefore(s, t, args)) return { text: 'You have already asked for exactly this in this run, and it is not done a second time. Carry on with the rest.' }
    if (s.test && t.risk !== 'read') return log('done', `Test run, so nothing happened. ${verdict === 'ask' ? 'You would be asked first' : 'It would do this by itself'}: ${label}`)
    if (verdict === 'ask') {
      const held = requestApproval({ tool: t.name, args: { ...inTheirName(by, false, () => spokenBy(s, t, args, true)), ...(project && 'filters' in t.input.shape && { within: project }) }, title: label, contactId: args.contactId ?? s.contactId, agentId: s.agentId, runId: s.runId, askedId: s.agentId ? by : null })
      return log('waiting', 'Not done yet. The owner has been asked to approve it, and you will hear back when they do. Do not try it again or another way. Finish anything that does not depend on it, then stop. The owner has the whole draft in front of them and knows that it waits, so in your last words only say why you did it like this and what they should know.', held.id)
    }
    const mine = { tool: t.name, args }
    underway.set(s.runId, [...underway.get(s.runId) ?? [], mine])
    const now = spokenBy(s, t, s.agentId && t.risk === 'outbound' ? disclose(t, args) : args, false)
    try { return log('done', await inTheirName(by, false, () => runAs({ actor: 'agent', runId: s.runId, depth: s.depth + 1, project }, () => useAs(t, now, { agentId: s.agentId, runId: s.runId })))) }
    finally { const left = underway.get(s.runId)!.filter(x => x !== mine); if (left.length) underway.set(s.runId, left); else underway.delete(s.runId) }
  } catch (err) {
    if (!(err instanceof AppError)) console.error(`[ai tool ${t.name}]`, err)
    const said = log('failed', err instanceof AppError ? err.message : 'That did not work')
    // Only the owner can connect something, so an agent has no use for the rest.
    return !s.agentId && err instanceof AppError ? { ...said, text: said.text + missingForAi(err) } : said
  }
}

// ---- Running ----

/** This is how the CRM writes down what was really done in a chat. A model that copies it has done nothing, so its version is taken out. */
export const withoutPretending = (text: string) => text.replace(/^\(You used a tool\..*$/gm, '').trim()

const live = new Map<string, { s: Session; stop: AbortController }>()
/** Ends runs that are working or waiting in line. What they already asked the owner can still be answered. */
export const stopLive = (which: (s: Session) => boolean) => { for (const { s, stop } of live.values()) if (which(s)) stop.abort() }
/** One run at a time per agent and contact, also when one carries on after a yes. These promises never fail. */
export const busy = new Map<string, Promise<unknown>>()
export const workKey = (agentId: string, contactId?: string | null) => `${agentId}:${contactId ?? ''}`
const runRow = (id: string) => { const run = db.select().from(aiRuns).where(eq(aiRuns.id, id)).get(); if (!run) throw notFound('Run'); return run }
const pendingFor = (runId: string) => db.select({ id: approvals.id }).from(approvals).where(and(eq(approvals.runId, runId), eq(approvals.status, 'pending'))).all()

/** Steps left to round off a run that has used all of its own: answer, leave a comment, tell the owner. */
const ROUND_OFF = 4
/** Lets Claude work with its tools until it is finished or everything left needs a yes. `more` is added to the prompt this time only. Failures are saved on the run and thrown. */
export const runSession = (s: Session, on: Live = {}, more = ''): Promise<AiRun> => runAs({ ...currentActor(), by: askerOf(s), ...(s.agentId && !s.byHand && { alone: false }), eyes: null, looks: false }, () => work(s, on, more))
/** The CRM itself keeps the books of a run. Only its tools and its prompt are in somebody's name. */
async function work(s: Session, on: Live, more: string): Promise<AiRun> {
  const stop = new AbortController()
  live.set(s.runId, { s, stop })
  let streamed = '', taken = 0, over = false
  const before = runRow(s.runId).steps.length
  const all = TOOLS.filter(t => offered(s, t)), near = s.topics ? all.filter(inReach(s.topics)) : all
  // Words Claude says before using a tool are notes along the way. Only what comes last is the answer.
  const flush = () => { const text = streamed.trim(); streamed = ''; if (text) addStep(s, on, { type: 'text', text, at: Date.now() }) }
  const use = async (t: Tool, args: unknown) => {
    // Let words that arrived just before this call be read first.
    await new Promise(resolve => setImmediate(resolve))
    if (stop.signal.aborted) return { text: 'Stopped', failed: true }
    flush()
    // Several look-ups can be asked for at once, so they are counted here, one by one.
    if (s.agentId && ++taken > s.maxSteps + (t.risk === 'read' ? 0 : ROUND_OFF)) {
      if (t.risk !== 'read') over = true
      return { text: 'This run may not take any more steps to look things up. Finish now with what you know: answer if you can, and hand the rest to the owner.', failed: true }
    }
    return useTool(s, t, args, on)
  }
  try {
    const reply = await callModel({
      system: all.some(takesFilters) ? `${s.system}\n\n${FILTERS}\n${alone() ? MINE : WHOSE}${groupsInUse() ? `\n${GROUPS}` : ''}` : s.system, prompt: s.prompt + more, files: modelFiles(s.fileIds ?? []), effort: s.effort ?? (!s.agentId && isBest(s.model) ? 'medium' : 'low'), rush: s.rush, model: s.model, who: payer(s), maxTurns: s.maxSteps + 1 + (s.agentId ? ROUND_OFF : 0), signal: stop.signal, timeoutMs: 10 * 60_000, urgent: !s.agentId, onUsage: u => addUsage(s.runId, u),
      check: () => { assertStill(s); assertReady({ background: !!s.agentId && !s.byHand, model: s.model, who: payer(s) }); const agent = agentOf(s); if (agent) assertWithinCap(agent) },
      onText: delta => { streamed += delta; on.onText?.(delta) },
      tools: [
        ...near.map(t => ({ name: t.name, description: t.description, input: t.input, run: (args: unknown) => use(t, args) })),
        ...(near.length < all.length ? [
          { ...MORE, run: async (args: unknown) => { const { data } = MORE.input.safeParse(args); return data ? { text: manual(all, data.topics) } : { text: 'Give one or more of the topics', failed: true } } },
          { ...USE, run: async (args: unknown) => { const { data } = USE.input.safeParse(args), t = all.find(x => x.name === data?.name); return t ? use(t, data!.input) : { text: `There is no tool "${data?.name ?? ''}". more_tools says which ones there are.`, failed: true } } },
        ] : []),
      ],
    })
    const held = runRow(s.runId).steps.slice(before).some(x => x.type === 'tool' && x.approvalId)
    if ((reply.outOfTurns || over) && !held) throw new AppError(`Stopped after ${s.maxSteps === 1 ? 'its one step' : `${s.maxSteps} steps`} without finishing`, { code: 'step_limit' })
    if (held) setSetting(heldKey(s.runId), { ...s, from: before })
    const run = saveRun(s.runId, { status: held ? 'needs_approval' : 'done', output: withoutPretending(reply.text) || withoutPretending(streamed), finishedAt: held ? null : Date.now() })!
    // The owner may have answered while Claude was still busy with the rest.
    if (held) void resumeRun(s.runId)
    return run
  } catch (err) {
    // The same as when it is refused at the start.
    const overCap = err instanceof AppError && err.data === 'agent'
    // What the owner already read of an answer they stopped stays in the chat.
    saveRun(s.runId, { status: overCap ? 'skipped' : 'failed', error: err instanceof Error ? err.message : String(err), ...(!s.agentId && streamed.trim() ? { output: streamed.trim() } : {}), finishedAt: Date.now() })
    throw err
  } finally { live.delete(s.runId) }
}

/** Once everything a run was waiting for has been answered, tells Claude what came of it and lets it finish. */
export const resumeRun = (runId: string): Promise<void> => asCrm(() => resume(runId))
async function resume(runId: string): Promise<void> {
  const run = db.select().from(aiRuns).where(eq(aiRuns.id, runId)).get()
  if (run?.status !== 'needs_approval' || pendingFor(runId).length) return
  const saved = getSetting<Session & { from: number }>(heldKey(runId))
  const asked = run.steps.slice(saved?.from ?? 0).flatMap(x => (x.type === 'tool' && x.approvalId ? [x.approvalId] : []))
  // A plain no needs no more thinking.
  const acted = saved && asked.length && db.select({ id: approvals.id }).from(approvals).where(and(inArray(approvals.id, asked), inArray(approvals.status, ['approved', 'failed']))).all().length
  const key = acted && saved.agentId ? workKey(saved.agentId, saved.contactId) : null
  // Something newer may have started the same agent on this person meanwhile.
  if (key) while (busy.has(key)) await busy.get(key)
  if (!db.update(aiRuns).set({ status: 'running' }).where(and(eq(aiRuns.id, runId), eq(aiRuns.status, 'needs_approval'))).run().changes) return
  removeSetting(heldKey(runId))
  changed('agents')
  if (!acted) return void saveRun(runId, { status: 'done', finishedAt: Date.now() })
  const { from: _, ...s } = saved, work = carryOn(s, run, asked).finally(() => changed('agents'))
  if (key) busy.set(key, work.finally(() => busy.delete(key)))
  await work
}
async function carryOn(s: Session, run: AiRun, asked: string[]) {
  try {
    if (s.wasOn && !s.byHand && !agentOf(s)?.enabled) throw new AppError('The agent was turned off, so it did not carry on')
    assertReady({ background: true, model: s.model, who: payer(s) })
    // Days may have passed since it asked.
    const done = run.steps.map(x => (x.type === 'text' ? `- You said: ${x.text}` : `- ${x.label}: ${x.status === 'failed' ? 'did not happen. ' : ''}${x.result}`)).join('\n')
    const answers = run.steps.flatMap(x => (x.type === 'tool' && x.approvalId && asked.includes(x.approvalId) ? [`- ${x.status === 'done' ? 'Yes, and it has been done just now' : 'Not done'}: ${x.label}. ${x.result}`] : []))
    const { news, name } = inTheirName(askerOf(s), true, () => ({ news: s.contactId ? listMessages({ contactId: s.contactId, limit: 30 }).filter(m => m.createdAt > run.createdAt && m.runId !== run.id) : [], name: findContact(s.contactId)?.name ?? 'the contact' }))
    await runSession(s, {}, `\n\n${[
      `This run was paused for the owner's approval and carries on now. Everything above is from when it started. ${nowLine()}`,
      `What has happened in it so far:\n${done}`,
      `What the owner has answered since:\n${answers.join('\n')}`,
      news.length && `New in the conversation since it started:\n${conversationText(news, name)}`,
      'Carry on from here. What is done is done: do not do it again, and do not say that you left it out. If nothing is left to do, say in one short sentence what has been done now.',
    ].filter(Boolean).join('\n\n')}`)
  } catch (err) {
    // The part the owner approved is done either way.
    saveRun(run.id, { status: 'done', error: err instanceof Error ? err.message : String(err), finishedAt: Date.now() })
  }
}

export async function resumeForApproval(approvalId: string) {
  const runId = db.select({ runId: approvals.runId }).from(approvals).where(eq(approvals.id, approvalId)).get()?.runId
  if (runId) await resumeRun(runId)
}

export function stopRun(id: string) {
  const run = runRow(id)
  if (live.has(id)) live.get(id)!.stop.abort()
  else if (run.status === 'running' || run.status === 'needs_approval') {
    saveRun(id, { status: 'failed', error: 'Stopped', finishedAt: Date.now() })
    removeSetting(heldKey(id))
  } else return
  dropQuestions(id)
}
/** What a run still wants a yes for is off the table. */
export const dropQuestions = (id: string) => { for (const a of pendingFor(id)) deny(a.id) }
ai.stopRun = stopRun
/** A restart ends whatever Claude was in the middle of. Runs whose approvals were all answered by then can carry on. */
export function recoverRuns() {
  db.update(aiRuns).set({ status: 'failed', error: 'The CRM closed while this was running', finishedAt: Date.now() }).where(and(eq(aiRuns.status, 'running'), notInArray(aiRuns.id, [...live.keys()]))).run()
  failHalfDone()
  for (const r of db.select({ id: aiRuns.id }).from(aiRuns).where(eq(aiRuns.status, 'needs_approval')).all()) void resumeRun(r.id)
}
