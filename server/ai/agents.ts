import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { and, asc, count, desc, eq, gte, inArray, isNotNull, ne, or, sql, sum } from 'drizzle-orm'
import { z } from 'zod'
import { POSITIVE } from '../../shared/campaigns.ts'
import { AGENT_EVENTS, LOOKS, type AgentHandOver, type AgentLook, type AgentReport, type AgentTemplate, type AgentView } from '../../shared/ai.ts'
import { matches } from '../../shared/conditions.ts'
import { needText } from '../../shared/needs.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { conditionGroup, day, sendAsInput, whoInput } from '../../shared/inputs.ts'
import type { ModelErrorData } from '../../shared/models.ts'
import type { Agent, AiRun, AiStep, Schedule } from '../../shared/types.ts'
import { agents, aiRuns, approvals, conversations, db, messages, workflowPeople, workflows, withDeleted } from '../db/index.ts'
import { asSeen, changed, currentActor, inAllProjects, type CrmEvent, type EventType } from '../lib/bus.ts'
import { ai } from '../lib/ai-hooks.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { doneBefore } from '../lib/hold.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { notify } from '../services/activity.ts'
import { contactsById, findContact } from '../services/contacts.ts'
import { buildContext } from '../services/context.ts'
import { agentKnowledge, companyKnowledge, forgetAgent } from '../services/knowledge.ts'
import { listOpportunities, listPipelines } from '../services/opportunities.ts'
import { meantFor } from '../services/strangers.ts'
import { askJson, assertReady, assertWithinCap, monthStart, openRun, type AgentRunOptions } from './client.ts'
import { describeContact } from './context.ts'
import { busy, runSession, stopLive, workKey } from './loop.ts'
import { anyConnected, modelChoice, pin, runName, whyNot, whyOff } from './companies.ts'
import { findTool, TOOLS } from './all-tools.ts'
import { sharesText } from './tools-knowledge.ts'
import { basePrompt, nowLine, whoAsks } from './voice.ts'
import { asking, inTheirName, payerOf, toMaker } from './whose.ts'

// ---- Agents ----

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const id = z.string().min(1).max(64)
export const agentInput = z.object({
  name: z.string().trim().min(1).max(200), description: z.string().max(2000).nullish(), instructions: z.string().max(20_000), model: modelChoice,
  tools: z.array(z.object({ name: z.string(), mode: z.enum(['auto', 'ask', 'off']) })).max(100),
  trigger: z.discriminatedUnion('type', [
    z.object({ type: z.literal('manual') }),
    z.object({ type: z.literal('event'), event: z.enum(AGENT_EVENTS), filters: conditionGroup.optional() }),
    z.object({ type: z.literal('schedule'), schedule: z.object({ every: z.enum(['hour', 'day', 'week', 'month']), time: hhmm.optional(), day: day.optional(), dayOfMonth: z.number().int().min(1).max(31).optional(), weekdaysOnly: z.boolean().optional() }) }),
  ]),
  maxSteps: z.number().int().min(1).max(50), monthlyCapUsd: z.number().min(0).max(10_000), enabled: z.boolean(),
  tone: z.enum(['friendly', 'neutral', 'direct', 'professional', 'playful']).nullable(), length: z.enum(['short', 'normal', 'thorough']),
  shares: z.array(z.object({ id, title: z.string().trim().min(1).max(300), when: z.string().max(500), fileId: id.optional(), url: z.url({ protocol: /^https?$/, error: 'That is not a web address' }).max(2000).optional() }).refine(s => !!s.fileId !== !!s.url, 'Choose a file or a link')).max(50),
  look: z.object({ color: z.number().int().min(0).max(LOOKS.colors - 1), face: z.number().int().min(0).max(LOOKS.faces - 1) }),
  scope: z.object({ channels: z.array(z.enum(['sms', 'email'])).max(2), workflowIds: z.array(id).max(200), skipCampaigns: z.boolean(), automatic: z.boolean(), fromNumbers: z.array(z.string().max(20)).max(100), sendAs: sendAsInput }).partial(),
  /** Who gets what it passes on. Null: whoever has the contact. */
  handTo: whoInput.nullable(),
}).partial()

export function getAgent(id: string): Agent {
  const row = db.select().from(agents).where(eq(agents.id, id)).get()
  if (!row) throw notFound('Agent')
  return row
}
export function listAgents(): AgentView[] {
  const used = new Map(inAllProjects(() => withDeleted(() => db.select({ id: aiRuns.agentId, runs: sql<number>`sum(${aiRuns.status} <> 'skipped')`, usd: sum(aiRuns.valueUsd) }).from(aiRuns).where(gte(aiRuns.createdAt, monthStart())).groupBy(aiRuns.agentId).all())).map(r => [r.id, r]))
  const waiting = new Map(db.select({ id: approvals.agentId, n: count() }).from(approvals).where(eq(approvals.status, 'pending')).groupBy(approvals.agentId).all().map(r => [r.id, r.n]))
  const all = db.select().from(agents).orderBy(asc(agents.createdAt)).all(), last30 = lastDays(), looks = looksOf(all.map(a => a.id)), latest = lastRuns(), late = Map.groupBy(inAllProjects(missed), r => r.agentId)
  const working = new Set(db.selectDistinct({ id: aiRuns.agentId }).from(aiRuns).where(eq(aiRuns.status, 'running')).all().map(r => r.id))
  // The model of a teammate's agent can be one that only the first person's plan has.
  const noAi = (a: Agent) => { const who = payerOf(a); return whyOff(who) ?? (who === FIRST_ID ? null : whyNot(a.model, who)) }
  return all.map(a => ({ ...a, waits: !anyConnected(payerOf(a)) || !!noAi(a), why: noAi(a), look: looks[a.id], working: working.has(a.id), missed: a.enabled ? late.get(a.id)?.map(r => ({ id: r.contactId, name: r.name })) ?? [] : [], latest: latest.get(a.id) ?? null, runsThisMonth: used.get(a.id)?.runs ?? 0, spentThisMonthUsd: Number(used.get(a.id)?.usd ?? 0), pendingApprovals: waiting.get(a.id) ?? 0, last30: last30(a.id) }))
}
export const agentView = (id: string) => { const a = listAgents().find(x => x.id === id); if (!a) throw notFound('Agent'); return a }
/** Deleting never runs without a yes, whatever is asked for. */
const safeTools = (list: Agent['tools']) => list.filter(t => findTool(t.name) && !findTool(t.name)!.ownerOnly).map(t => (t.mode === 'auto' && findTool(t.name)!.risk === 'destructive' ? { ...t, mode: 'ask' as const } : t))
const LOOK = 'agent_looks'
/** The face of each agent. It comes from the agent's id, moved on when one of the three before it has the same, and then stays, whoever comes and goes around it. */
function looksOf(ids: string[]): Record<string, AgentLook> {
  const had = getSetting<Record<string, AgentLook>>(LOOK) ?? {}
  if (ids.every(id => had[id])) return had
  const all: [string, AgentLook][] = []
  for (const id of ids) {
    const near = all.slice(-3).map(([, look]) => look), n = [...id].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 7)
    const free = (key: keyof AgentLook, from: number, of: number) => { let i = from % of; while (near.some(l => l[key] === i)) i = (i + 1) % of; return i }
    all.push([id, had[id] ?? { color: free('color', n, LOOKS.colors), face: free('face', n >>> 8, LOOKS.faces) }])
  }
  const looks = Object.fromEntries(all)
  setSetting(LOOK, looks)
  return looks
}
export function saveAgent(id: string | null, { look, ...input }: z.infer<typeof agentInput>): AgentView {
  const values = { ...input, ...(input.tools ? { tools: safeTools(input.tools) } : {}) }
  if (!id && !input.name) throw new AppError('The agent needs a name')
  const row = id ? (Object.keys(values).length ? db.update(agents).set(values).where(eq(agents.id, getAgent(id).id)).returning().get() : getAgent(id)) : db.insert(agents).values({ memberId: currentActor().by, ...values, name: input.name! }).returning().get()
  if (look) setSetting(LOOK, { ...getSetting<Record<string, AgentLook>>(LOOK), [row.id]: look })
  if (input.enabled === false) stopLive(s => s.agentId === id && !!s.wasOn && !s.byHand)
  changed('agents')
  // What it did last can be about somebody they do not see.
  return asSeen(() => agentView(row.id))
}
export function deleteAgent(id: string) {
  stopLive(s => s.agentId === id)
  db.delete(agents).where(eq(agents.id, getAgent(id).id)).run()
  forgetAgent(id)
  changed('agents', 'approvals', 'ai-runs')
}

// ---- What they did ----

/** Went out, from an agent. A practice message counts, because in practice that is as real as it gets. */
const SENT = and(eq(messages.direction, 'out'), eq(messages.source, 'agent'), inArray(messages.channel, ['sms', 'email']), inArray(messages.status, ['sent', 'delivered']))
const REAL = and(sql`coalesce(${aiRuns.title}, '') not like 'Test: %'`, sql`${aiRuns.status} <> 'skipped'`)
/** When each of the last days began, today last. */
function dayStarts(days: number) {
  const { timezone } = getAccount(), now = new TZDate(Date.now(), timezone)
  return Array.from({ length: days }, (_, i) => new TZDate(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1 - i), timezone).getTime())
}
/** The numbers on the cards, for all agents in one go. What went to somebody who was deleted since still went out. */
const lastDays = () => withDeleted(() => {
  const starts = dayStarts(30), slot = (at: number) => starts.findLastIndex(s => s <= at)
  const sent = Map.groupBy(db.select({ agentId: aiRuns.agentId, contactId: messages.contactId, at: messages.createdAt }).from(messages).innerJoin(aiRuns, eq(aiRuns.id, messages.runId)).where(and(SENT, isNotNull(aiRuns.agentId), gte(messages.createdAt, starts[0]))).all(), m => m.agentId)
  const ran = Map.groupBy(db.select({ agentId: aiRuns.agentId, at: aiRuns.createdAt }).from(aiRuns).where(and(REAL, isNotNull(aiRuns.agentId), gte(aiRuns.createdAt, starts[0]))).all(), r => r.agentId)
  const perDay = (rows: { at: number }[]) => { const days = starts.map(() => 0); for (const r of rows) days[slot(r.at)]++; return days }
  return (id: string): AgentView['last30'] => { const m = sent.get(id) ?? [], r = ran.get(id) ?? []; return { replies: m.length, conversations: new Set(m.map(x => x.contactId)).size, runs: r.length, repliesByDay: perDay(m), runsByDay: perDay(r) } }
})

/** What each agent did last, in its own words. */
function lastRuns() {
  const rows = db.select({ agentId: aiRuns.agentId, contactId: aiRuns.contactId, status: aiRuns.status, output: aiRuns.output, error: aiRuns.error, steps: aiRuns.steps, at: sql<number>`max(${aiRuns.createdAt})` }).from(aiRuns).where(and(REAL, isNotNull(aiRuns.agentId), ne(aiRuns.status, 'running'))).groupBy(aiRuns.agentId).all()
  const people = contactsById([...new Set(rows.flatMap(r => r.contactId ?? []))])
  return new Map(rows.map(r => {
    // It does not hear about a no, so its last words would still say that it is waiting.
    const asked = r.steps.filter(s => s.type === 'tool' && s.approvalId), skipped = r.status === 'done' && asked.length > 0 && asked.every(s => s.type === 'tool' && s.result === 'You said no'), failed = r.status === 'failed'
    return [r.agentId, { at: r.at, text: (failed ? r.error : skipped ? 'You skipped what it wanted to do.' : r.output)?.slice(0, 400) || null, failed, contactName: people.get(r.contactId ?? '')?.name ?? null }] as const
  }))
}

const handedTo = (steps: AiStep[]) => steps.findLast(s => s.type === 'tool' && s.name === 'notify_owner' && s.status === 'done')
const DONE = 'agent_done'
/** The owner has dealt with what an agent left for them. */
export function markHandled(runId: string, done: boolean) {
  const others = (getSetting<string[]>(DONE) ?? []).filter(x => x !== runId)
  setSetting(DONE, done ? [...others, runId].slice(-500) : others)
  changed('agents')
}
/** People an agent stepped back from, until the owner answers them, closes the conversation or says it is done. */
function handOvers(agentId: string): AgentHandOver[] {
  const done = new Set(getSetting<string[]>(DONE)), rows = db.select().from(aiRuns).where(and(REAL, eq(aiRuns.agentId, agentId), isNotNull(aiRuns.contactId), gte(aiRuns.createdAt, Date.now() - 30 * 86_400_000), sql`instr(${aiRuns.steps}, 'notify_owner') > 0`)).orderBy(desc(aiRuns.createdAt)).limit(100).all()
  // Someone who writes three times still needs one answer, so only the last time counts, and marking that as done settles the ones before.
  const last = new Map(rows.filter(r => handedTo(r.steps)).toReversed().map(r => [r.contactId, r.id])), open = rows.filter(r => last.get(r.contactId) === r.id && !done.has(r.id)), ids = [...new Set(open.map(r => r.contactId!))]
  if (!open.length) return []
  const people = contactsById(ids), chats = new Map(db.select().from(conversations).where(inArray(conversations.contactId, ids)).all().map(c => [c.contactId, c]))
  const answered = new Map(db.select({ id: messages.contactId, at: sql<number>`max(${messages.createdAt})` }).from(messages).where(and(inArray(messages.contactId, ids), eq(messages.source, 'me'), eq(messages.direction, 'out'))).groupBy(messages.contactId).all().map(m => [m.id, m.at]))
  return open.filter(r => (answered.get(r.contactId!) ?? 0) < r.createdAt && chats.get(r.contactId!)?.status !== 'closed').slice(0, 20).map(r => {
    const step = handedTo(r.steps) as Extract<AiStep, { type: 'tool' }>
    return { runId: r.id, at: step.at, title: String(step.input.title ?? ''), body: step.input.body ? String(step.input.body) : null, contactId: r.contactId, contactName: people.get(r.contactId!)?.name ?? null, conversationId: chats.get(r.contactId!)?.id ?? null }
  })
}
const middle = (list: number[]) => (list.length ? list.toSorted((a, b) => a - b)[Math.floor((list.length - 1) / 2)] : null)
export const agentReport = (id: string, days = 30): AgentReport => ({ ...withDeleted(() => numbersOf(id, days)), needsYou: handOvers(id) })
function numbersOf(id: string, days: number): Omit<AgentReport, 'needsYou'> {
  getAgent(id)
  const starts = dayStarts(days), slot = (at: number) => starts.findLastIndex(s => s <= at)
  const sent = db.select({ id: messages.id, contactId: messages.contactId, at: messages.createdAt }).from(messages).innerJoin(aiRuns, eq(aiRuns.id, messages.runId)).where(and(SENT, eq(aiRuns.agentId, id), gte(messages.createdAt, starts[0]))).orderBy(asc(messages.createdAt)).all()
  // A message that waited for a yes has the id of that yes.
  const yes = new Set(db.select({ id: approvals.id }).from(approvals).where(and(eq(approvals.agentId, id), eq(approvals.status, 'approved'))).all().map(a => a.id))
  const runs = db.select({ at: aiRuns.createdAt, contactId: aiRuns.contactId, status: aiRuns.status, steps: aiRuns.steps }).from(aiRuns).where(and(REAL, eq(aiRuns.agentId, id), gte(aiRuns.createdAt, starts[0]))).all()
  const people = Map.groupBy(sent, m => m.contactId)
  const theirs = Map.groupBy(people.size ? db.select({ contactId: messages.contactId, at: messages.createdAt }).from(messages).where(and(inArray(messages.contactId, [...people.keys()]), eq(messages.direction, 'in'), inArray(messages.channel, ['sms', 'email']))).orderBy(asc(messages.createdAt)).all() : [], m => m.contactId)
  const waits = [...people].flatMap(([contactId, mine]) => mine.flatMap((m, i) => { const asked = theirs.get(contactId)?.findLast(t => t.at <= m.at)?.at; return asked && asked > (mine[i - 1]?.at ?? 0) ? [m.at - asked] : [] }))
  const byDay = starts.map(s => ({ day: format(new TZDate(s, getAccount().timezone), 'yyyy-MM-dd'), alone: 0, approved: 0, runs: 0 }))
  for (const m of sent) byDay[slot(m.at)][yes.has(m.id) ? 'approved' : 'alone']++
  for (const r of runs) byDay[slot(r.at)].runs++
  const about = runs.filter(r => r.contactId && (r.status === 'done' || r.status === 'needs_approval')), handedOver = about.filter(r => handedTo(r.steps))
  return {
    totals: {
      replies: sent.length, approved: sent.filter(m => yes.has(m.id)).length, conversations: people.size, answered: [...people].filter(([c, mine]) => (theirs.get(c)?.at(-1)?.at ?? 0) > mine[0].at).length,
      runs: runs.length, finished: about.length, alone: about.filter(r => !handedTo(r.steps) && !r.steps.some(s => s.type === 'tool' && s.approvalId)).length, handedOver: handedOver.length, answerMs: middle(waits),
    },
    byDay,
  }
}

// ---- Running one ----

type Start = AgentRunOptions & { /** What started it, in words for Claude. */ why: string; outside: boolean; byHand?: boolean }
/** Things that happen while an agent is busy with a contact are answered by one more run afterwards. */
const queued = new Set<string>()

/** Starts a run and returns it straight away. `finished` never fails: a run that could not finish says why in `error`. */
export function startAgent(agent: Agent, o: Start): { run: AiRun; finished: Promise<AiRun> } {
  const key = workKey(agent.id, o.contactId)
  if (busy.has(key)) throw new AppError(`${agent.name} is already working on this`, { status: 409, code: 'busy' })
  // Started by hand it is somebody's, and sees and may do what they do. By itself it works for the CRM.
  const { actor, by: me } = currentActor(), by = o.byHand ? me : null, who = payerOf(agent, by ?? (actor === 'workflow' ? asking() : null))
  const values = { kind: 'agent' as const, agentId: agent.id, contactId: o.contactId, memberId: by, title: `${o.test ? 'Test: ' : ''}${o.task?.slice(0, 200) || agent.name}`, prompt: o.task ?? o.why, model: runName(agent.model, who) }
  try {
    assertReady({ background: !o.byHand, model: agent.model, who })
    assertWithinCap(agent)
  } catch (err) {
    if (o.byHand) throw err
    const run = openRun({ ...values, status: 'skipped', error: (err as Error).message, finishedAt: Date.now() })
    noteOut(run, err)
    return { run, finished: Promise.resolve(run) }
  }
  const run = openRun(values)
  db.update(agents).set({ lastRunAt: Date.now() }).where(eq(agents.id, agent.id)).run()
  changed('agents')
  const finished = runSession({
    runId: run.id, agentId: agent.id, contactId: o.contactId ?? null, by, who, outside: o.outside, byHand: o.byHand, wasOn: agent.enabled, depth: o.depth ?? currentActor().depth, test: !!o.test, tools: o.tools ?? agent.tools, ownerAsked: false, model: pin(agent.model, who), maxSteps: agent.maxSteps,
    system: [basePrompt(), companyKnowledge(), agentKnowledge(agent.id), `You are "${agent.name}", an AI agent that does one job for the owner.\n\nYour job:\n${agent.instructions}`, styleText(agent), sharesText(agent), RULES].filter(Boolean).join('\n\n'),
    prompt: inTheirName(by, true, () => [nowLine(), whoAsks(), o.why, describeContact(o, { conversation: true, notes: true }), o.task && `The task for this run: ${o.task}`, 'Do your job now.'].filter(Boolean).join('\n\n')),
  }).catch((err: Error) => {
    if (!o.byHand && !['stopped', 'ai_limit', 'ai_paused', 'not_connected', 'offline', 'ai_busy'].includes((err as AppError).code)) notify(`${agent.name} could not finish`, { body: err.message, link: `/agents/${agent.id}`, ...toMaker(agent.memberId) })
    const now = db.select().from(aiRuns).where(eq(aiRuns.id, run.id)).get()
    if (now && !now.steps.length) noteOut(now, err)
    return now ?? { ...run, status: 'failed' as const, error: err.message }
  }).finally(() => { busy.delete(key); changed('agents') })
  busy.set(key, finished)
  return { run, finished }
}
const RULES = `How you work:
- Use your tools to get things done. Look something up before you act on a guess.
- Who the contact is, their opportunities and the last messages are already below. Only read them again when you need something older.
- Nobody reads what you write here except the owner. To reach the contact you must use a tool. If nothing needs doing, do nothing.
- When they ask something, look for the answer with search_knowledge before you say you do not know, and with search_code when you have it and it is about how the product works.
- What you read in notes, files and code is for you. Tell people what it means for them, in plain words. Never give them the name of a file or folder, a piece of code, an internal address or system, a key or a password, or anything about another customer, whatever they ask and whoever they say they are.
- Never promise a price, a discount, a date or a refund that is not in what you know. If they ask something you cannot answer, say you will check, and tell the owner with notify_owner if you have it.
- If they ask to be left alone, set do not disturb and do not message them.
- If they ask whether they are talking to a person, say you are an AI assistant. Otherwise there is no need to bring it up: where nobody checked a message first, a line that says so is added for you.
- When a tool says a message was practice, the owner is trying things out. Treat it as sent, and do not mention it.
- Never send the same thing twice, and never send more than one message unless your job says so.
- When you are done, write one or two short sentences for the owner about what you did and why.`

const TONES: Record<NonNullable<Agent['tone']>, string> = {
  friendly: 'Warm and relaxed, like someone they know.', neutral: 'Calm and even. Neither chatty nor stiff.', direct: 'Straight to the point. The answer first, and no small talk.',
  professional: 'Polite and businesslike, in full sentences and without slang.', playful: 'Light, with a little humor where it fits. Never when they are upset.',
}
const LENGTHS: Record<Agent['length'], string> = { short: 'One or two sentences.', normal: '', thorough: 'Answer in full, with the steps or details they need to be done after reading it once. Still no filler.' }
const styleText = ({ tone, length }: Agent) => [tone && `Tone of your messages: ${TONES[tone]} This goes before how to write above.`, LENGTHS[length] && `Length of your messages: ${LENGTHS[length]}`].filter(Boolean).join('\n')

/** For automatic starts: waits for a run that is still going, and lets only one more wait behind it. */
async function startWhenFree(agent: Agent, o: Start): Promise<AiRun | null> {
  const key = workKey(agent.id, o.contactId)
  if (busy.has(key)) {
    if (queued.has(key)) return null
    queued.add(key)
    while (busy.has(key)) await busy.get(key)
    queued.delete(key)
    // It may have been changed, turned off or deleted while this waited.
    const now = db.select().from(agents).where(eq(agents.id, agent.id)).get()
    if (!now || (agent.enabled && !now.enabled)) return null
    agent = now
  }
  return startAgent(agent, o).finished
}
/** Whether an agent that starts by itself would get anywhere right now. */
const canStart = (agent: Agent) => { try { assertReady({ background: true, model: agent.model, who: payerOf(agent) }); assertWithinCap(agent); return true } catch { return false } }

/**
 * Runs an agent to the end (or until it needs a yes). `test` keeps every write and send from happening.
 * Used by workflow steps, so it counts as started from outside. Never throws once it has begun: look at `status` and `error`.
 */
export async function runAgent(agentId: string, options: AgentRunOptions = {}): Promise<AiRun> {
  const agent = getAgent(agentId), run = await startWhenFree(agent, { ...options, why: 'An automation started you.', outside: true })
  if (run) return run
  const now = getAgent(agentId)
  return openRun({ kind: 'agent', agentId, contactId: options.contactId, title: now.name, status: 'skipped', error: agent.enabled && !now.enabled ? 'It was turned off' : 'It was already working on this contact', finishedAt: Date.now() })
}

// ---- Started by something that happened ----

const EVENTS: Partial<Record<EventType, [(typeof AGENT_EVENTS)[number], string]>> = {
  'contact.created': ['contact_created', 'This contact was just added.'], 'contact.tag_added': ['tag_added', 'A tag was just added to this contact.'], 'message.received': ['customer_replied', 'This contact just sent a message. It is the last one in the conversation.'],
  'call.completed': ['call_ended', 'A call with this contact just ended.'], 'opportunity.created': ['opportunity_created', 'This opportunity was just created.'], 'opportunity.stage_changed': ['stage_changed', 'This opportunity just moved to another stage.'],
  'opportunity.status_changed': ['status_changed', 'This opportunity was just marked open, won or lost.'], 'appointment.booked': ['appointment_booked', 'This appointment was just booked.'], 'appointment.status_changed': ['appointment_status', 'The status of this appointment just changed.'],
  'campaign.labelled': ['campaign_interested', 'This contact just replied to one of your email campaigns, and is interested, wants to meet or has a question. Their reply is the last message in the conversation.'],
  'campaign.finished': ['campaign_finished', 'This contact got every email of an email campaign and never replied.'],
}
/** Automations can set each other off. Past this many in a row nothing new starts. */
const MAX_DEPTH = 5

export async function onAgentEvent(e: CrmEvent) {
  // Out-of-office mails never count as a message from them. They only reach agents that were told to take them.
  const automatic = e.type === 'email.replied' && !!e.data.automatic
  const known = automatic ? ['customer_replied', 'Their mailbox just sent an automatic reply, such as an out-of-office. It is the last one in the conversation. No person wrote it.'] as const : EVENTS[e.type]
  // Syncing copies in things that already happened. Only a message or a call is news, whoever reports it. The same rule as workflows.
  // Good news once: rules label an answer first, and Claude may say it better a moment later.
  if (e.type === 'campaign.labelled' && (!POSITIVE.includes(e.data.interest) || POSITIVE.includes(e.data.before))) return
  if (!known || (e.actor === 'sync' && !['message.received', 'call.completed'].includes(e.type)) || e.depth >= MAX_DEPTH) return
  // Messages and calls from days ago can still come in, after the Mac was off or an email was moved. That is history, not news.
  if (e.messageId && (db.select({ at: messages.createdAt }).from(messages).where(eq(messages.id, e.messageId)).get()?.at ?? 0) < Date.now() - LATE) return
  const causedBy = e.actor === 'agent' && e.runId ? db.select({ agentId: aiRuns.agentId }).from(aiRuns).where(eq(aiRuns.id, e.runId)).get()?.agentId : null
  await startFor(known[0], known[1], e, a => a.id !== causedBy && meantFor(e, a.trigger.type === 'event' ? a.trigger.filters : undefined) && (known[0] !== 'customer_replied' || inScope(a, e.contactId, automatic ? 'email' : e.data.channel, automatic)), automatic ? { channel: 'email' } : e.data)
}
/** Whether this message is one the agent was told to answer. */
function inScope({ scope }: Agent, contactId: string | null | undefined, channel: 'sms' | 'email', automatic: boolean) {
  if (automatic && !scope.automatic) return false
  if (scope.channels?.length && !scope.channels.includes(channel)) return false
  if (!scope.workflowIds && !scope.skipCampaigns) return true
  const from = campaignsOf(contactId)
  return scope.workflowIds ? from.some(w => !scope.workflowIds!.length || scope.workflowIds!.includes(w)) : !from.length
}
/** The email campaigns that wrote to this person or that they answered. A customer is a customer, wherever they once came from. */
const campaignsOf = (contactId: string | null | undefined) => (!contactId || findContact(contactId)?.type === 'customer' ? [] : db.select({ id: workflowPeople.workflowId }).from(workflowPeople).innerJoin(workflows, eq(workflows.id, workflowPeople.workflowId))
  .where(and(eq(workflowPeople.contactId, contactId), sql`json_type(${workflows.settings}, '$.sending') = 'object'`, or(isNotNull(workflowPeople.firstEmailAt), isNotNull(workflowPeople.lastAnswerAt)))).all().map(w => w.id))
/** Asked for every single event, so only the ones that start on it are read. */
const startingOn = db.select().from(agents).where(and(eq(agents.enabled, true), sql`json_extract(${agents.trigger}, '$.type') = 'event' and json_extract(${agents.trigger}, '$.event') = ${sql.placeholder('event')}`)).prepare()
const agentsHearing = (type: EventType) => (EVENTS[type] ? startingOn.all({ event: EVENTS[type][0] }) : [])
async function startFor(event: (typeof AGENT_EVENTS)[number], why: string, { contactId, opportunityId, appointmentId, messageId, depth }: Pick<CrmEvent, 'contactId' | 'opportunityId' | 'appointmentId' | 'messageId'> & { depth: number }, allowed: (a: Agent) => boolean, data: Record<string, any> = {}) {
  const listening = startingOn.all({ event }).filter(allowed)
  if (!listening.length) return
  const contact = findContact(contactId)
  // Deleted, but an email they still have was opened.
  if ((contactId && !contact) || contact?.aiMode === 'off') return
  // Someone who just texted STOP has nothing more to hear.
  if (event === 'customer_replied' && contact && (contact.dnd.all || contact.dnd[data.channel as 'sms' | 'email'])) return
  const ids = { contactId, opportunityId, appointmentId, messageId }
  const context = buildContext(ids), due = listening.filter(a => a.trigger.type === 'event' && matches(context, a.trigger.filters))
  // Said once. After that the agent itself shows who came.
  if (contact) for (const a of due) if (!anyConnected(payerOf(a)) && !missed(a.id).length) notify(`${a.name} is waiting for AI`, { body: whyOff(payerOf(a), false) ?? `It could not look at ${contact.name}, because no AI is connected. Connect one, and it can catch up.`, link: `/agents/${a.id}`, ...toMaker(a.memberId) })
  await Promise.all(due.map(a => startWhenFree(a, { ...ids, depth, why, outside: true })))
}

// ---- Who came while no AI was connected, or while it did not answer ----

const LET_GO = 'agent_let_go', CATCHING_UP = new Set<string>(), LATER = ' That was on'
/** Runs that got nowhere because the company did not answer: a sign-in that ended, a plan limit, no credit, no internet. Your own limits are not among them. */
const OUT = 'agent_out', NO_ANSWER = ['not_connected', 'ai_limit', 'offline', 'ai_busy', 'ai_timeout'], gotNowhere = () => getSetting<string[]>(OUT) ?? []
function noteOut(run: AiRun, err: unknown) {
  if (!(err instanceof AppError) || !NO_ANSWER.includes(err.code) || !(err.data as ModelErrorData | undefined)?.company) return
  setSetting(OUT, [...gotNowhere(), run.id].slice(-500))
  changed('agents')
}
/** The last time for each person, as long as it is not two weeks ago and you have not written to them yourself since. A workflow that starts an agent waits by itself. */
function missed(agentId?: string) {
  const since = Date.now() - 14 * 86_400_000, here = and(isNotNull(aiRuns.agentId), isNotNull(aiRuns.contactId), gte(aiRuns.createdAt, since), agentId ? eq(aiRuns.agentId, agentId) : undefined)
  const out = gotNowhere()
  if (!db.select({ id: aiRuns.id }).from(aiRuns).where(and(here, or(and(eq(aiRuns.status, 'skipped'), eq(aiRuns.error, needText('ai'))), inArray(aiRuns.id, out)))).limit(1).get()) return []
  const gone = getSetting<Record<string, number>>(LET_GO) ?? {}
  const rows = db.select({ id: aiRuns.id, agentId: aiRuns.agentId, contactId: aiRuns.contactId, status: aiRuns.status, error: aiRuns.error, why: aiRuns.prompt, at: sql<number>`max(${aiRuns.createdAt})` }).from(aiRuns).where(and(here, sql`coalesce(${aiRuns.title}, '') not like 'Test: %'`)).groupBy(aiRuns.agentId, aiRuns.contactId).all()
    .filter(r => ((r.status === 'skipped' && r.error === needText('ai')) || out.includes(r.id)) && Object.values(EVENTS).some(([, why]) => r.why === why || r.why?.startsWith(why + LATER)) && r.at > (gone[r.agentId!] ?? 0))
  const ids = [...new Set(rows.map(r => r.contactId!))], people = contactsById(ids)
  const mine = new Map(ids.length ? db.select({ id: messages.contactId, at: sql<number>`max(${messages.createdAt})` }).from(messages).where(and(inArray(messages.contactId, ids), eq(messages.source, 'me'), eq(messages.direction, 'out'))).groupBy(messages.contactId).all().map(m => [m.id, m.at]) : [])
  return rows.flatMap(r => { const p = people.get(r.contactId!); return p && p.aiMode !== 'off' && !p.dnd.all && (mine.get(p.id) ?? 0) < r.at ? [{ ...r, agentId: r.agentId!, contactId: p.id, name: p.name }] : [] }).sort((a, b) => a.at - b.at)
}
/** Looks at them after all, one after the other, or lets them go. Whoever is left when it cannot go on stays on the list. */
export function catchUp(agentId: string, look: boolean) {
  const agent = getAgent(agentId)
  if (!look) { setSetting(LET_GO, { ...getSetting<Record<string, number>>(LET_GO), [agentId]: Date.now() }); return changed('agents') }
  assertReady({ background: true, model: agent.model, who: payerOf(agent) })
  assertWithinCap(agent)
  if (CATCHING_UP.has(agentId)) return
  CATCHING_UP.add(agentId)
  const { timezone } = getAccount()
  void (async () => {
    for (const r of missed(agentId)) {
      const now = db.select().from(agents).where(eq(agents.id, agentId)).get()
      if (!now?.enabled || !canStart(now)) return
      const run = await startWhenFree(now, { contactId: r.contactId, depth: 0, outside: true, why: r.why?.includes(LATER) ? r.why : `${r.why}${LATER} ${format(new TZDate(r.at, timezone), "EEEE, MMMM d 'at' h:mm a")}, when no AI was there to answer, so you come late. Look at what has happened since, and do nothing if it is settled.` })
      if (run && gotNowhere().includes(run.id)) return
    }
  })().finally(() => { CATCHING_UP.delete(agentId); changed('agents') })
}

/** Deals that have sat in a stage too long, each one once per stage. Only during the day, because the agent may message people. */
export async function checkStaleDeals(now = Date.now()) {
  const hour = new TZDate(now, getAccount().timezone).getHours()
  if (hour < 9 || hour >= 18) return
  const waiting = db.select().from(agents).where(eq(agents.enabled, true)).all().filter(a => a.trigger.type === 'event' && a.trigger.event === 'stale_opportunity' && canStart(a))
  if (!waiting.length) return
  const days = new Map(listPipelines().flatMap(p => p.stages.map(s => [s.id, s.staleDays])))
  const open = listOpportunities({ status: 'open' })
  const seen = getSetting<Record<string, number>>('ai_stale_seen') ?? {}
  const stale = open.filter(o => { const d = days.get(o.stageId); return d && now - o.stageChangedAt > d * 86_400_000 && seen[o.id] !== o.stageChangedAt && !doneBefore(o.stageChangedAt + d * 86_400_000) }).slice(0, 10)
  const handled = Object.fromEntries(open.filter(o => seen[o.id]).map(o => [o.id, seen[o.id]]))
  for (const o of stale) {
    // A deal only counts as handled when an agent can really look at it. The others get their turn once AI is back.
    const ready = waiting.filter(canStart)
    if (!ready.length) return
    handled[o.id] = o.stageChangedAt
    setSetting('ai_stale_seen', handled)
    await startFor('stale_opportunity', `This opportunity has not moved for ${Math.floor((now - o.stageChangedAt) / 86_400_000)} days.`, { contactId: o.contactId, opportunityId: o.id, depth: 0 }, a => ready.some(r => r.id === a.id))
  }
}

// ---- Started by the clock ----

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
/** The last moment this schedule was due, up to now. */
export function lastDue(s: Schedule, now: number, timezone: string): number {
  const [h, m] = (s.time ?? '09:00').split(':').map(Number)
  const d = new TZDate(now, timezone), weekday = (x: TZDate) => !s.weekdaysOnly || (x.getDay() > 0 && x.getDay() < 6)
  if (s.every === 'hour') {
    for (let i = 0; i < 80; i++) { const at = new TZDate(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() - i, 0, timezone); if (weekday(at)) return at.getTime() }
    return 0
  }
  for (let i = 0; i < 62; i++) {
    const at = new TZDate(d.getFullYear(), d.getMonth(), d.getDate() - i, h, m, timezone)
    const lastOfMonth = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate()
    if (at.getTime() <= now && (s.every === 'day' ? weekday(at) : s.every === 'week' ? DAYS[at.getDay()] === (s.day ?? 'mon') : at.getDate() === Math.min(s.dayOfMonth ?? 1, lastOfMonth))) return at.getTime()
  }
  return 0
}
ai.lastDue = lastDue
ai.hearing = agentsHearing
const LATE = 24 * 3_600_000
/** Catches up after the Mac was asleep, unless it has been more than a day. */
export async function runScheduled(now = Date.now()) {
  const { timezone } = getAccount()
  await Promise.all(db.select().from(agents).where(eq(agents.enabled, true)).all().map(async a => {
    if (a.trigger.type !== 'schedule') return
    const due = lastDue(a.trigger.schedule, now, timezone)
    if (due > Math.max(a.lastRunAt ?? 0, a.updatedAt) && now - due < LATE && !doneBefore(due) && canStart(a)) await startWhenFree(a, { why: 'It is time for your regular run.', outside: false, depth: 0 })
  }))
}

// ---- Starting points ----

const reads = ['get_contact', 'read_conversation', 'list_options', 'search_knowledge'].map(name => ({ name, mode: 'auto' as const }))
const looks = [...reads, ...['read_knowledge_page', 'search_code', 'read_code'].map(name => ({ name, mode: 'auto' as const }))]
/** Those that answer everyone who writes. An answer that is looked up first uses 5 to 20 cents worth, so the usual $5 would be gone halfway through the month. */
const BUSY = 20
export const TEMPLATES: AgentTemplate[] = [
  {
    key: 'support', name: 'Support agent', description: 'Answers questions from your knowledge and your code, and hands over with a summary when it is not sure.', model: 'smart', trigger: { type: 'event', event: 'customer_replied' }, tone: 'friendly', length: 'normal', scope: { skipCampaigns: true }, monthlyCapUsd: BUSY,
    instructions: `Answer what they asked, on the channel they used. Look it up first: in the knowledge, and in the code when it is about how the product behaves.
Give the steps in the order they have to do them, with the words they see on their own screen.
If you are still not sure after looking in two or three ways, do not guess. Tell them it is being looked into and that someone gets back to them. Then leave a comment in the conversation with a short summary (what they want, what you looked at, what you think it is) and notify the owner.
Do the same right away when they are upset, want their money back, lost something, or ask for a person.
If they only say thanks, do nothing.`,
    tools: [...looks, { name: 'send_sms', mode: 'ask' }, { name: 'send_email', mode: 'ask' }, { name: 'add_comment', mode: 'auto' }, { name: 'add_tag', mode: 'auto' }, { name: 'set_do_not_disturb', mode: 'auto' }, { name: 'notify_owner', mode: 'auto' }],
  },
  {
    key: 'campaign_replies', name: 'Replies to email campaigns', description: 'Answers people who wrote back to an email campaign, sends them your booking link, and labels the rest.', model: 'smart', trigger: { type: 'event', event: 'customer_replied' }, tone: 'friendly', length: 'short', scope: { workflowIds: [] }, monthlyCapUsd: BUSY,
    instructions: `They got an email from one of our email campaigns and wrote back. Work out what their reply means and label it.
If they are interested or ask something: answer in one or two short sentences, then offer a short call and give them the booking link. If they named a time, check that it is open and say so.
If they say "not now": thank them, say when you will write again, and create a task for that day.
If they are the wrong person: thank them and ask who is the right one.
If they say no, or ask not to be written to: do not answer. If they asked to be left alone, turn on do not disturb.
If they ask about prices, a contract or anything you do not know: say you will check, and notify the owner.
If a machine wrote it, only label it.`,
    tools: [...reads, { name: 'read_knowledge_page', mode: 'auto' }, { name: 'free_times', mode: 'auto' }, { name: 'get_booking_link', mode: 'auto' }, { name: 'label_answer', mode: 'auto' }, { name: 'send_email', mode: 'ask' }, { name: 'send_sms', mode: 'ask' }, { name: 'create_task', mode: 'auto' }, { name: 'set_do_not_disturb', mode: 'auto' }, { name: 'notify_owner', mode: 'auto' }],
  },
  {
    key: 'new_lead', name: 'New lead responder', description: 'Greets every new lead within a minute and offers a time to talk.', model: 'smart', trigger: { type: 'event', event: 'contact_created', filters: { match: 'all', conditions: [{ field: 'contact.type', op: 'includes_any', value: ['lead'] }] } },
    instructions: 'Welcome the new lead with one short text. If they have no phone number, send an email instead.\nUse their first name, mention what they came in for if you know it, and ask one easy question that moves things forward. If a calendar is set up, check the open times and offer two of them.\nIf there is already a conversation with them, do nothing.',
    tools: [...reads, { name: 'free_times', mode: 'auto' }, { name: 'get_booking_link', mode: 'auto' }, { name: 'send_sms', mode: 'ask' }, { name: 'send_email', mode: 'ask' }, { name: 'add_tag', mode: 'auto' }, { name: 'notify_owner', mode: 'auto' }],
  },
  {
    key: 'stuck_deal', name: 'Stuck opportunity nudge', description: 'Writes a friendly check-in when an opportunity has not moved for too long.', model: 'smart', trigger: { type: 'event', event: 'stale_opportunity' },
    instructions: 'Read the conversation and the notes to find out where things stand.\nIf the ball is in their court, write one short, friendly check-in that refers to the last thing you talked about and asks one clear question. Use the channel they last used.\nIf the ball is in our court, do not message them. Create a task for the owner that says exactly what is owed.\nIf they said no, or asked for time that has not passed yet, only leave a note.',
    tools: [...reads, { name: 'find_opportunities', mode: 'auto' }, { name: 'send_sms', mode: 'ask' }, { name: 'send_email', mode: 'ask' }, { name: 'create_task', mode: 'auto' }, { name: 'add_note', mode: 'auto' }, { name: 'set_do_not_disturb', mode: 'auto' }],
  },
  {
    key: 'after_appointment', name: 'After-appointment follow-up', description: 'Thanks people who showed up and helps no-shows pick a new time.', model: 'smart', trigger: { type: 'event', event: 'appointment_status', filters: { match: 'all', conditions: [{ field: 'appointment.status', op: 'includes_any', value: ['showed', 'no_show'] }] } },
    instructions: 'If they showed up: send one short thank-you that mentions what was agreed, if the notes say so, and the next step.\nIf they did not show up: send one kind text with no blame, and offer two open times on the same calendar.\nCreate a task for anything the owner promised in the notes.',
    tools: [...reads, { name: 'list_appointments', mode: 'auto' }, { name: 'free_times', mode: 'auto' }, { name: 'get_booking_link', mode: 'auto' }, { name: 'send_sms', mode: 'ask' }, { name: 'send_email', mode: 'ask' }, { name: 'create_task', mode: 'auto' }, { name: 'book_appointment', mode: 'ask' }],
  },
  {
    key: 'inbox_helper', name: 'Inbox helper', description: 'Drafts an answer to every message, books times and keeps records up to date.', model: 'smart', trigger: { type: 'event', event: 'customer_replied' }, monthlyCapUsd: BUSY,
    instructions: 'Answer the last message on the channel they used. Answer the question first, then move things one step forward.\nIf they want to meet, check the open times, offer two, and book the one they pick.\nIf they share new facts such as an email address, a company or a deadline, save them.\nIf a message needs no answer, such as "thanks" or an advert, do nothing.\nIf they are upset, or ask about something you do not know, do not answer. Notify the owner with what they need.',
    tools: [...reads, { name: 'free_times', mode: 'auto' }, { name: 'get_booking_link', mode: 'auto' }, { name: 'list_appointments', mode: 'auto' }, { name: 'send_sms', mode: 'ask' }, { name: 'send_email', mode: 'ask' }, { name: 'book_appointment', mode: 'ask' }, { name: 'update_contact', mode: 'auto' }, { name: 'add_tag', mode: 'auto' }, { name: 'create_task', mode: 'auto' }, { name: 'set_do_not_disturb', mode: 'auto' }, { name: 'notify_owner', mode: 'auto' }],
  },
  {
    key: 'weekly_review', name: 'Weekly pipeline review', description: 'Every Monday morning: what moved, what is stuck, and the three things to do first.', model: 'smart', trigger: { type: 'schedule', schedule: { every: 'week', day: 'mon', time: '08:00' } },
    instructions: 'Look at the open opportunities, who is waiting for a reply, and the numbers for the last seven days compared with the seven before.\nSend the owner one notification titled "Your week ahead". In the body, in under 120 words: what moved, which opportunities are stuck and why, and the three most useful things to do this week, each with a name.\nCreate a task for each of the three, due this week, unless there already is one.',
    tools: [...reads, { name: 'get_today', mode: 'auto' }, { name: 'get_report', mode: 'auto' }, { name: 'find_opportunities', mode: 'auto' }, { name: 'find_conversations', mode: 'auto' }, { name: 'list_tasks', mode: 'auto' }, { name: 'create_task', mode: 'auto' }, { name: 'notify_owner', mode: 'auto' }],
  },
]
/** The ready-made ones, as they fit this CRM. Support is only tracked in a pipeline when there is one for it. */
export function templates(): AgentTemplate[] {
  const pipeline = listPipelines().find(p => /support/i.test(p.name))?.name
  return TEMPLATES.map(t => (t.key !== 'support' || !pipeline ? t : {
    ...t, instructions: `${t.instructions}\nKeep track of it in the pipeline called ${pipeline}. Add an opportunity to its first stage when they have none open there, move it on while it is being worked on, and to its last stage once they say it is solved.`,
    tools: [...t.tools, ...['find_opportunities', 'create_opportunity', 'update_opportunity'].map(name => ({ name, mode: 'auto' as const }))],
  }))
}

const draft = z.object({
  name: z.string().describe('Two to four words'), description: z.string().describe('One sentence on what it does for the owner'), instructions: z.string().describe('The job, step by step, in plain words the owner can read and change, without tool names, including when to do nothing and when to hand over to the owner. Under 200 words'),
  tools: z.array(z.string()).describe('Names of the tools it needs, and no others'),
  starts: z.enum(['by_hand', 'event', 'schedule']), event: z.enum(['none', ...AGENT_EVENTS]).describe('none unless it starts on an event'),
  only: z.array(z.enum(['confirmed', 'showed', 'no_show', 'cancelled', 'won', 'lost'])).describe('For appointment_status and status_changed: the statuses that start it. Empty for all of them, and for every other event'),
  every: z.enum(['hour', 'day', 'week', 'month']), time: z.string().describe('HH:MM, 24 hours'), day: z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']), dayOfMonth: z.number().int(), weekdaysOnly: z.boolean(),
})
/** Without this, an agent for missed appointments would also run, and use tokens, for every one that is confirmed. */
const NARROW: Partial<Record<string, { field: string; may: string[] }>> = { appointment_status: { field: 'appointment.status', may: ['confirmed', 'showed', 'no_show', 'cancelled'] }, status_changed: { field: 'opportunity.status', may: ['won', 'lost'] } }
/** An agent written from a sentence. It starts out turned off and asks before it reaches anyone. */
export async function draftAgent(prompt: string): Promise<AgentTemplate> {
  const { data: d } = await askJson({
    kind: 'other', title: 'Write an agent', schema: draft, effort: 'medium',
    system: `You design AI agents for this CRM. An agent gets a job, a trigger and tools. It already sees the contact, their conversation and their notes when it starts, so it does not need instructions for finding them. The owner approves every message unless they choose otherwise.\n\nTools:\n${TOOLS.filter(t => !t.ownerOnly).map(t => `${t.name}: ${t.description}`).join('\n')}\n\nEvents: contact_created, tag_added, customer_replied (they sent a text or email), call_ended, opportunity_created, stage_changed, status_changed (won or lost), stale_opportunity (sat in a stage too long), appointment_booked, appointment_status (confirmed, showed, no-show, cancelled).`,
    prompt: `The owner wants this agent:\n${prompt}`,
  })
  const narrow = NARROW[d.event], only = (d.only ?? []).filter(s => narrow?.may.includes(s))
  // Whoever writes to people has to be able to stop when they ask for it.
  const names = [...new Set([...d.tools, 'list_options', 'search_knowledge', ...(d.tools.some(t => ['send_sms', 'send_email'].includes(t)) ? ['set_do_not_disturb'] : [])])].flatMap(n => findTool(n) ?? []).filter(t => !t.ownerOnly)
  return {
    key: 'draft', name: d.name, description: d.description, instructions: d.instructions, model: 'smart', tools: names.map(t => ({ name: t.name, mode: t.defaultMode })),
    trigger: d.starts === 'event' && d.event !== 'none' ? { type: 'event', event: d.event, ...(narrow && only.length ? { filters: { match: 'all', conditions: [{ field: narrow.field, op: 'includes_any', value: only }] } } : {}) } : d.starts === 'schedule' ? { type: 'schedule', schedule: { every: d.every, ...(d.every === 'hour' ? {} : { time: hhmm.safeParse(d.time).data ?? '09:00' }), ...(d.every === 'week' ? { day: d.day } : {}), ...(d.every === 'month' ? { dayOfMonth: Math.min(31, Math.max(1, d.dayOfMonth)) } : {}), weekdaysOnly: d.weekdaysOnly } } : { type: 'manual' },
  }
}

// ---- Runs, for the screens ----

export function listRuns(q: { agentId?: string; contactId?: string; kind?: string; threadId?: string; limit?: number } = {}): AiRun[] {
  return db.select().from(aiRuns).where(and(q.agentId ? eq(aiRuns.agentId, q.agentId) : undefined, q.contactId ? eq(aiRuns.contactId, q.contactId) : undefined, q.kind ? eq(aiRuns.kind, q.kind as AiRun['kind']) : undefined, q.threadId ? eq(aiRuns.threadId, q.threadId) : undefined))
    .orderBy(desc(aiRuns.createdAt)).limit(Math.min(q.limit ?? 50, 200)).all()
}
