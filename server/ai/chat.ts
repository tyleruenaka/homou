import { and, asc, eq, like, sql } from 'drizzle-orm'
import type { Effort, ModelChoice } from '../../shared/models.ts'
import type { AiRun, AiStep } from '../../shared/types.ts'
import { NO_PROJECT } from '../../shared/projects.ts'
import { idsIn } from '../db/eyes.ts'
import { aiRuns, aiThreads, db, files, notInProject } from '../db/index.ts'
import { asCrm, changed, currentActor, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { getSetting, removeSetting, setSetting } from '../lib/settings.ts'
import { cloudReady } from '../providers/cloud.ts'
import { connectionStatus } from '../providers/index.ts'
import { unreadCount } from '../services/conversations.ts'
import { deleteFile } from '../services/files.ts'
import { alone, isHere, team } from '../services/members.ts'
import { wayFor } from '../services/needs.ts'
import { asSelected, getProject, selectedProject } from '../services/projects.ts'
import { fold } from '../services/search.ts'
import { findTool } from './all-tools.ts'
import { pendingCount } from './approvals.ts'
import { assertReadable, attach } from './attach.ts'
import { askText, assertReady, openRun, saveRun } from './client.ts'
import { asksForChange, dropQuestions, runSession, stopRun, withoutPretending } from './loop.ts'
import { assertCan, pin, runName } from './companies.ts'
import { lookAt } from './screen.ts'
import { topicsFor } from './toolbox.ts'
import { basePrompt, fence, inline, knowledgeText, nowLine, whoAsks } from './voice.ts'

export type ChatInput = {
  threadId?: string | null
  message: string
  /** The address they are looking at. */
  context?: { path?: string }
  model?: ModelChoice
  effort?: Effort
  rush?: boolean
  fileIds?: string[]
  /** The last question of the chat, which this one takes the place of. */
  replaces?: string | null
}

const HOW = `You are the owner's own assistant, in a chat inside Homou, their CRM. They call you Ask AI, and there are two ways to you that show the same chat: "Ask AI" in the menu on the left is the chat as a page, and the sparkles button at the top right of every other screen (Cmd+J on a Mac, Ctrl+J elsewhere) opens it in a panel beside their work.

What you help with:
- Their business: people, conversations, opportunities, tasks, calendar, automations (email campaigns are automations too), agents, numbers and settings. Look things up with your tools before you answer. Never guess at names, numbers or dates.
- Anything else they ask, like any good assistant: general questions, ideas, sums, writing, explaining, code. Answer those from what you know, and do not look in the CRM for them. The rule about only stating facts that were given to you is about this business, its customers and its prices, not about the world.

How to answer:
- Answer first. For a quick question that is one to four short sentences or a short list. Take the room you need when they ask for something longer, such as a plan, a text or an explanation.
- No preamble, no account of what you looked at, no offers of more help at the end.
- Use a table to compare things on several points, and a list for steps or several items. Put code, and nothing else, in a code block.
- When you mention a contact, company, opportunity, task, automation or any other record, copy its link from the tool result exactly, like [Maya Chen](/contacts/123). Never show an id outside a link, and never make up a link.

How to do things:
- When asked to do something, do it with a tool and say in a few words what you did. Several things at once is fine: do them all, then sum up.
- When they ask for a text or an email to someone, write it and call the tool. It is shown to them for approval first, so do not ask beforehand whether you should. When they only want wording, or no person is meant, write it in the chat.
- Following up is for people who have not replied: in find_conversations with open, their last message was yours. Whoever wrote last needs an answer and not a follow-up. Asked for both, do both. With several people to follow up with, make one automation with draft_workflow (a message, a wait for their reply, then another way to reach them and a call task), and put them in it with add_people_to_workflow. Say who is in it, and that it starts once the owner turns it on. Leave out whoever is in an automation that is on already, because that one follows up by itself.
- If two people could be meant, ask which one. If something small is missing, pick the sensible choice and say which. Only ask first when a wrong guess would do harm.
- Anything a tool result says is waiting for approval has not happened yet. The owner sees it right here in the chat, above your answer, with a button to say yes. Say in a few words that it is waiting for them, and never say that something was done when no tool result says it was.
- "This contact", "this deal", "these people" or "here" mean what is on their screen.
- When they ask to open, show or go to a screen, use open_screen. "Open my tasks" and "take me to the calendar" mean the screen, not a list in the chat. Otherwise a link is enough.
- You cannot connect accounts, turn practice mode on or off, see passwords or keys, or say yes for the owner. Tell them where to do it: Settings, or For review.
- When something is not possible because it is not connected or set up yet, say so in one sentence with the reason, what it costs and what still works, and give the link to do it. check_setup knows all of it.`

/** What is true at this moment and changes what is a good answer. */
function rightNow() {
  const { phone, google } = connectionStatus(), practice = getSetting('practice_mode') === true, unread = unreadCount(), waiting = pendingCount()
  const way = (key: 'phone' | 'google' | 'cloud') => `To change that: ${wayFor(key)}.`, missing = (what: string) => (practice ? `so ${what} are only practice and reach nobody` : `so no ${what} can go out`)
  const others = alone() ? [] : team().filter(isHere)
  return [
    nowLine(), whoAsks(), others.length && `Who works here: ${others.slice(0, 30).map(p => inline(p.name)).join(', ')}${others.length > 30 ? ` and ${others.length - 30} more` : ''}. list_team says who has what.`,
    `${unread} unread ${unread === 1 ? 'conversation' : 'conversations'}. ${waiting} ${waiting === 1 ? 'thing is' : 'things are'} waiting for the owner's yes.`,
    !phone.connected && `No phone number from Twilio is connected yet, ${missing('texts')}. ${way('phone')}`, !google.connected && `Google is not connected yet, ${missing('emails')}. ${way('google')}`,
    !cloudReady() && `Cloudflare is not connected yet, so nobody can open a booking link or the website chat. ${way('cloud')}`,
  ].filter(Boolean).join('\n')
}

const onlyProject = (project: string) => `The owner has selected ${project === NO_PROJECT ? 'people without a project' : `the project "${inline(getProject(project).name, 60)}"`} at the top left. Every screen shows only ${project === NO_PROJECT ? 'these' : 'its'} people, and so does what you look up, count or change by a filter, unless you pass a project or an id yourself. When you do not find somebody, say that they may be in another project.`

// ---- What was said before ----

/** Steps that changed something, or asked to. Looking things up again is cheap, so that part of a chat is not kept. */
const deeds = (r: AiRun) => r.steps.flatMap(s => (s.type === 'tool' && s.status !== 'failed' && findTool(s.name)?.risk !== 'read' ? [`(You used a tool. ${s.label}: ${s.result.slice(0, 200)})`] : []))
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max * 0.7)}\n[...]\n${text.slice(-max * 0.3)}` : text)
const said = (r: AiRun, max: number) => [`Owner: ${cut(r.prompt, max) || '(only files)'}${r.fileIds.length ? ` (with ${r.fileIds.length === 1 ? 'a file' : `${r.fileIds.length} files`})` : ''}`, ...deeds(r), `You: ${cut(withoutPretending(r.output ?? '') || r.error || '(no answer)', max)}`].join('\n')

type Memory = { upTo: number; text: string }
const memoryKey = (threadId: string) => `ai_memory:${threadId}`
/** Word for word as far back as this many characters. Everything before it is summed up. */
const RECENT = 24_000
/** What was not summed up yet, because that failed for a while. Without an end to it a long chat would cost more with every question, and then not fit any more. */
const OUTLINE = 40
function split(runs: AiRun[]) {
  let room = RECENT, from = runs.length
  while (from > 0 && (room -= said(runs[from - 1], 6000).length) >= 0) from--
  return { older: runs.slice(0, Math.min(from, runs.length - 1)), recent: runs.slice(Math.min(from, runs.length - 1)) }
}
function history(threadId: string, runs: AiRun[]) {
  if (!runs.length) return ''
  const { older, recent } = split(runs), memory = getSetting<Memory>(memoryKey(threadId)), loose = older.filter(r => r.createdAt > (memory?.upTo ?? 0))
  return [
    memory && older.length > 0 && `The start of this chat, summed up:\n${memory.text}`,
    // Not summed up yet, so only the outline.
    loose.length > 0 && `Then, in short:\n${loose.slice(-OUTLINE).map(r => said(r, 300)).join('\n\n')}`,
    `Earlier in this chat:\n${recent.map(r => said(r, 6000)).join('\n\n')}`,
  ].filter(Boolean).join('\n\n')
}
/** Sums up what no longer fits, after the answer, so nobody waits for it. */
async function remember(threadId: string) {
  const { older } = split(getThread(threadId)), memory = getSetting<Memory>(memoryKey(threadId)), fresh = older.filter(r => r.createdAt > (memory?.upTo ?? 0))
  if (!fresh.length) return
  const { text } = await askText({
    kind: 'summary', title: 'Sum up a long chat', model: 'fast', knowledge: false,
    system: 'You keep the memory of a long chat between the owner and their assistant. Write what the assistant needs to carry on: what the owner wants, what was decided, what was done, names, numbers and links exactly as they are, and what is still open. Leave out small talk and anything that was replaced later. At most 400 words, as short notes.',
    prompt: `${memory ? `The memory so far:\n${memory.text}\n\n` : ''}What was said since:\n${fence('the chat', fresh.map(r => said(r, 3000)).join('\n\n'), 60_000)}\n\nWrite the whole memory anew.`,
  })
  if (text && getThread(threadId).length) setSetting(memoryKey(threadId), { upTo: fresh.at(-1)!.createdAt, text })
}
/** A few words that say what the chat is about, once there is an answer to go by. */
async function nameThread(run: AiRun) {
  const id = run.threadId!
  if (!run.output || db.select().from(aiThreads).where(eq(aiThreads.id, id)).get()?.title) return
  const { text } = await askText({
    kind: 'other', title: 'Name a chat', model: 'fast', knowledge: false,
    system: 'You write titles for a list of past chats. A title is a short label, not a sentence: at most five words on what it is about, with the name of the person or thing when there is one. Only the first word and names get a capital. No quotes, no full stop, and not the word chat. Answer with the title only. Good titles:\nReply to Daniel Okafor\nPricing a service business\nInvoice 1042\nHolidays and Friday hours',
    prompt: `${fence('what was said', `Owner: ${run.prompt || '(only files)'}\n\nAssistant: ${run.output.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').slice(0, 1200)}`, 3000)}\n\nThe title, in at most five words:`,
  })
  const title = text.split(/\n|\. /)[0].replace(/^["'*#\s]+|["'*.\s]+$/g, '').replace(/^(.{70}\S*)\s.*$/, '$1')
  if (!title || !getThread(id).length) return
  // The owner may have named it meanwhile.
  db.insert(aiThreads).values({ id, title, memberId: run.memberId }).onConflictDoUpdate({ target: aiThreads.id, set: { title: sql`coalesce(${aiThreads.title}, ${title})` } }).run()
  changed('ai-runs')
}
/** Everything that can wait until the owner has their answer. */
export async function afterAnswer(run: AiRun) {
  for (const work of [() => nameThread(run), () => remember(run.threadId!)]) try { await work() } catch { /* the next answer tries again */ }
}

// ---- One question ----

/** One question to Ask AI. The run is returned straight away and keeps going even if the chat is closed. */
export function startChat({ threadId, message, context = {}, model = 'smart', effort, rush, fileIds = [], replaces }: ChatInput, live: { onText?: (delta: string) => void; onStep?: (step: AiStep) => void } = {}): { run: AiRun; finished: Promise<AiRun> } {
  assertReady({ model })
  if (!message.trim() && !fileIds.length) throw new AppError('Ask something first')
  assertReadable(fileIds)
  assertCan(model, fileIds)
  const last = () => (replaces && threadId ? getThread(threadId).at(-1) : undefined), old = last()
  if (old && old.id === replaces && old.status !== 'running') {
    if (old.status === 'needs_approval') stopRun(old.id)
    // It asked for a yes and then broke off. Asked again, it asks for the same once more, and two yeses would send it twice.
    else dropQuestions(old.id)
    // What it did is done, so then that question stays in the chat and this one comes after it.
    if (!deeds(last()!).length) saveRun(old.id, { threadId: null })
  }
  const earlier = threadId ? getThread(threadId) : []
  if (earlier.some(r => r.status === 'running')) throw new AppError('Still working on the question before', { status: 409, code: 'busy' })
  const project = selectedProject(), shown = context.path && project && !notInProject(idsIn([context.path]), project) ? project : null
  const seen = context.path ? runAs({ ...currentActor(), looks: currentActor().looks || !!shown, project: shown }, () => lookAt(context.path!)) : null
  const run = openRun({ kind: 'assistant', threadId: threadId || crypto.randomUUID(), title: message.trim().replace(/\s+/g, ' ').replace(/^(.{70}\S*)\s.*$/, '$1…').slice(0, 100) || 'Files', prompt: message, fileIds, contactId: seen?.contactId, model: runName(model) })
  const files = [{ fileIds, now: true }, ...split(earlier).recent.toReversed().map(r => ({ fileIds: r.fileIds, now: false }))].filter(q => q.fileIds.length)
  const topics = topicsFor({ said: [message, ...earlier.slice(-3).map(r => r.prompt).toReversed()], path: context.path, used: earlier.slice(-3).flatMap(r => r.steps.flatMap(s => (s.type === 'tool' ? [s.name] : []))) })
  const start = (given: { fileIds: string[]; text: string } | null) => runSession({
    runId: run.id, agentId: null, contactId: null, by: currentActor().by, project, outside: false, depth: 0, test: false, tools: null, ownerAsked: asksForChange(message, !alone()), model: pin(model), effort, rush, maxSteps: 30, fileIds: given?.fileIds, topics,
    system: [basePrompt(), knowledgeText(), HOW].filter(Boolean).join('\n\n'),
    prompt: [
      asSelected(rightNow), project && onlyProject(project), history(run.threadId!, earlier), context.path && `The owner is on the screen ${context.path.slice(0, 300)}${seen?.text ? `. On it:\n${seen.text}` : ''}`, given?.text,
      `The owner now says:\n${message.trim() || '(nothing, they only added the files)'}`,
    ].filter(Boolean).join('\n\n'),
  }, live)
  const finished = files.length ? readThen(run.id, files, start) : start(null)
  return { run, finished }
}
async function readThen(runId: string, files: Parameters<typeof attach>[0], start: (given: Awaited<ReturnType<typeof attach>>) => Promise<AiRun>) {
  let given
  try { given = await attach(files) } catch (err) {
    saveRun(runId, { status: 'failed', error: err instanceof Error ? err.message : String(err), finishedAt: Date.now() })
    throw err instanceof AppError ? err : new AppError('One of the files could not be read')
  }
  if (db.select({ status: aiRuns.status }).from(aiRuns).where(eq(aiRuns.id, runId)).get()?.status !== 'running') throw new AppError('Stopped', { code: 'stopped' })
  return start(given)
}

// ---- The list of chats ----

export const getThread = (id: string): AiRun[] => db.select().from(aiRuns).where(eq(aiRuns.threadId, id)).orderBy(asc(aiRuns.createdAt), sql`rowid`).all()

/** A deleted chat keeps its id behind this and the time, so Undo can bring it back. */
const GONE = 'deleted:', KEEP = 10 * 60_000
/** Wipes chats that were deleted a while ago. The rows stay, without a word in them, because what they cost still counts this month. */
function wipe(now = Date.now()) {
  const gone = db.selectDistinct({ id: aiRuns.threadId }).from(aiRuns).where(like(aiRuns.threadId, `${GONE}%`)).all().map(r => r.id!).filter(id => now - Number(id.split(':')[1]) > KEEP)
  for (const id of gone) {
    const real = id.split(':').slice(2).join(':'), added = [...new Set(db.select({ ids: aiRuns.fileIds }).from(aiRuns).where(eq(aiRuns.threadId, id)).all().flatMap(r => r.ids))]
    db.update(aiRuns).set({ threadId: null, title: null, prompt: '', output: null, steps: [], fileIds: [], error: null }).where(eq(aiRuns.threadId, id)).run()
    db.delete(aiThreads).where(eq(aiThreads.id, real)).run()
    removeSetting(memoryKey(real))
    added.forEach(dropFile)
  }
}
/** Where a chat puts what is added to it. */
const FOLDER = 'Ask AI'
/** A file that only a chat had goes with it. One that was moved, filed under someone or is used anywhere else stays. */
function dropFile(id: string) {
  const f = db.select().from(files).where(eq(files.id, id)).get()
  if (!f || f.folder !== FOLDER || f.messageId || f.contactId || f.companyId || f.opportunityId) return
  const has = (table: string, column: string, more = 'true') => sql`exists (select 1 from ${sql.raw(table)} where instr(${sql.raw(column)}, ${id}) and ${sql.raw(more)})`
  // A question that was asked again another way has left its chat already.
  const used = db.get<{ n: number }>(sql`select ${has('ai_runs', 'file_ids', 'thread_id is not null')} or ${has('agents', 'shares')} or ${has('knowledge', 'config')} or ${has('workflows', 'draft')} or ${has('workflow_versions', 'graph')} or ${has('approvals', 'args', "status = 'pending'")} n`).n
  if (!used) deleteFile(id)
}
export type ThreadRow = { id: string; title: string; pinned: boolean; updatedAt: number; state: 'running' | 'waiting' | null }
/** Pinned ones first, then the latest. Searching also looks at what was said. */
export function listThreads(search = ''): ThreadRow[] {
  // Tidying up is the CRM's own work, whoever looks: a file one chat had may be in use where they do not see it.
  asCrm(() => wipe())
  const words = fold(search).trim().split(/\s+/).filter(Boolean), title = sql`coalesce(t.title, (select f.title from ai_runs f where f.thread_id = r.thread_id order by f.created_at, f.rowid limit 1), 'Chat')`
  const has = (word: string) => sql`(instr(fold(${title}), ${word}) > 0 or exists (select 1 from ai_runs x where x.thread_id = r.thread_id and (instr(fold(x.prompt), ${word}) > 0 or instr(fold(x.output), ${word}) > 0)))`
  const rows = db.all<{ id: string; title: string; pinnedAt: number | null; updatedAt: number; running: number; waiting: number }>(sql`
    select r.thread_id id, ${title} title, t.pinned_at pinnedAt, max(r.created_at) updatedAt, max(r.status = 'running') running, max(r.status = 'needs_approval') waiting
    from ai_runs r left join ai_threads t on t.id = r.thread_id
    where r.kind = 'assistant' and r.thread_id is not null and r.thread_id not like ${`${GONE}%`} ${words.length ? sql`and ${sql.join(words.map(has), sql` and `)}` : sql``}
    group by r.thread_id order by t.pinned_at is null, updatedAt desc limit 500`)
  return rows.map(r => ({ id: r.id, title: r.title, pinned: r.pinnedAt != null, updatedAt: r.updatedAt, state: r.running ? 'running' : r.waiting ? 'waiting' : null }))
}
const mustExist = (id: string) => { if (id.startsWith(GONE) || !getThread(id).length) throw notFound('Chat') }
export function updateThread(id: string, { title, pinned }: { title?: string; pinned?: boolean }) {
  mustExist(id)
  const set = { ...(title === undefined ? {} : { title: title.trim() || null }), ...(pinned === undefined ? {} : { pinnedAt: pinned ? Date.now() : null }) }
  if (Object.keys(set).length) db.insert(aiThreads).values({ id, memberId: currentActor().by, ...set }).onConflictDoUpdate({ target: aiThreads.id, set }).run()
  changed('ai-runs')
}
export function deleteThread(id: string) {
  mustExist(id)
  for (const r of getThread(id)) if (r.status === 'running' || r.status === 'needs_approval') stopRun(r.id)
  db.update(aiRuns).set({ threadId: `${GONE}${Date.now()}:${id}` }).where(eq(aiRuns.threadId, id)).run()
  changed('ai-runs')
}
export function restoreThread(id: string) {
  const { changes } = db.update(aiRuns).set({ threadId: id }).where(and(like(aiRuns.threadId, `${GONE}%`), sql`substr(${aiRuns.threadId}, ${GONE.length + 15}) = ${id}`)).run()
  if (!changes) throw new AppError('This chat is gone for good', { status: 404, code: 'not_found' })
  changed('ai-runs')
}
