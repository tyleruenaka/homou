import { eq, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import type { AiRunView } from '../../shared/ai.ts'
import type { AiRun, WorkflowGraph } from '../../shared/types.ts'
import { agentInput, agentReport, agentView, catchUp, deleteAgent, draftAgent, getAgent, listAgents, listRuns, markHandled, saveAgent, startAgent, templates } from '../ai/agents.ts'
import { approvalView, approve, deny, editApproval, listApprovals, pendingCount } from '../ai/approvals.ts'
import { afterAnswer, deleteThread, getThread, listThreads, restoreThread, startChat, updateThread } from '../ai/chat.ts'
import { aiStatus, connect, disconnect, saveAiSettings } from '../ai/client.ts'
import { modelChoice } from '../ai/companies.ts'
import { draftReply, getBrief, morningText, rewrite, runAction, suggestUpdates, writeAbout, writeBrief } from '../ai/helpers.ts'
import { listen, MOST } from '../ai/listen.ts'
import { stopLive, stopRun } from '../ai/loop.ts'
import { lookAt } from '../ai/screen.ts'
import { toolInfo } from '../ai/all-tools.ts'
import { draftWorkflow } from '../ai/workflow-draft.ts'
import { agents, aiRuns, db, files as fileRows } from '../db/index.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { body, num } from '../lib/http.ts'
import { note } from '../services/audit.ts'
import { contactsById, getContact } from '../services/contacts.ts'

export const aiRoutes = new Hono()
const id = z.string().min(1).max(64)
const TOO_LONG = `That is too long. Dictate up to ${MOST.seconds / 60} minutes at a time.`
const ask = z.string().trim().min(1).max(10_000)

function runViews(rows: AiRun[]): AiRunView[] {
  const people = contactsById([...new Set(rows.flatMap(r => r.contactId ?? []))]), bots = new Map(db.select({ id: agents.id, name: agents.name }).from(agents).all().map(a => [a.id, a.name]))
  const wanted = [...new Set(rows.flatMap(r => r.fileIds))], files = new Map((wanted.length ? db.select({ id: fileRows.id, name: fileRows.name, mime: fileRows.mime, size: fileRows.size }).from(fileRows).where(inArray(fileRows.id, wanted)).all() : []).map(f => [f.id, f]))
  return rows.map(r => ({ ...r, files: r.fileIds.flatMap(f => files.get(f) ?? []), agentName: bots.get(r.agentId ?? '') ?? null, contactName: people.get(r.contactId ?? '')?.name ?? null }))
}

// ---- Connection ----

aiRoutes.get('/status', async c => c.json(await aiStatus()))
aiRoutes.post('/connect', async c => { await connect(await body(c, z.discriminatedUnion('mode', [z.object({ mode: z.literal('signin') }), z.object({ mode: z.literal('key'), key: z.string().trim().min(10).max(500) })]))); note('connected', { detail: { name: 'Claude' } }); return c.json(await aiStatus()) })
aiRoutes.post('/disconnect', async c => { disconnect(); note('disconnected', { detail: { name: 'Claude' } }); return c.json(await aiStatus()) })
aiRoutes.patch('/settings', async c => {
  const input = await body(c, z.object({ paused: z.boolean(), monthlyCapUsd: z.number().min(0).max(100_000), disclosure: z.string().max(500) }).partial())
  saveAiSettings(input)
  if (input.paused) stopLive(() => true)
  return c.json(await aiStatus())
})
aiRoutes.get('/tools', c => c.json(toolInfo()))

// ---- Agents and runs ----

aiRoutes.get('/agents', c => c.json(listAgents()))
aiRoutes.post('/agents', async c => c.json(saveAgent(null, await body(c, agentInput)), 201))
aiRoutes.get('/agents/templates', c => c.json(templates()))
aiRoutes.post('/agents/draft', async c => c.json(await draftAgent((await body(c, z.object({ prompt: ask }))).prompt)))
aiRoutes.get('/agents/:id', c => c.json(agentView(c.req.param('id'))))
aiRoutes.get('/agents/:id/report', c => c.json(agentReport(c.req.param('id'), Math.min(90, Math.max(7, Math.round(num(c, 'days') || 30))))))
aiRoutes.patch('/agents/:id', async c => c.json(saveAgent(c.req.param('id'), await body(c, agentInput))))
aiRoutes.post('/agents/:id/missed', async c => { catchUp(c.req.param('id'), (await body(c, z.object({ look: z.boolean() }))).look); return c.json({ ok: true }) })
aiRoutes.delete('/agents/:id', c => { deleteAgent(c.req.param('id')); return c.json({ ok: true }) })
aiRoutes.post('/agents/:id/run', async c => {
  const agent = getAgent(c.req.param('id')), { contactId, task, test } = await body(c, z.object({ contactId: id.nullish(), task: z.string().max(10_000).optional(), test: z.boolean().optional() }))
  if (contactId) getContact(contactId)
  // A test follows the same limits the agent would have when an event starts it.
  const { run } = startAgent(agent, { contactId, task, test, byHand: true, outside: !!test && agent.trigger.type === 'event', depth: 0, why: 'The owner started you by hand.' })
  return c.json(runViews([run])[0])
})
aiRoutes.get('/runs', c => { const { agentId, contactId, kind } = c.req.query(); return c.json(runViews(listRuns({ agentId, contactId, kind, limit: num(c, 'limit') }))) })
aiRoutes.get('/runs/:id', c => { const run = db.select().from(aiRuns).where(eq(aiRuns.id, c.req.param('id'))).get(); if (!run) throw notFound('Run'); return c.json(runViews([run])[0]) })
aiRoutes.post('/runs/:id/done', async c => { markHandled(c.req.param('id'), (await body(c, z.object({ done: z.boolean() }))).done); return c.json({ ok: true }) })
aiRoutes.post('/runs/:id/stop', c => { stopRun(c.req.param('id')); return c.json({ ok: true }) })

// ---- Waiting for a yes ----

aiRoutes.get('/approvals', c => c.json(listApprovals(c.req.query('status'))))
aiRoutes.get('/approvals/count', c => c.json({ count: pendingCount() }))
aiRoutes.get('/approvals/:id', c => c.json(approvalView(c.req.param('id'))))
aiRoutes.patch('/approvals/:id', async c => c.json(editApproval(c.req.param('id'), (await body(c, z.object({ args: z.record(z.string(), z.unknown()) }))).args)))
aiRoutes.post('/approvals/:id/approve', async c => c.json(await approve(c.req.param('id'), await body(c, z.object({ always: z.boolean().optional() })))))
aiRoutes.post('/approvals/:id/deny', c => c.json(deny(c.req.param('id'))))

// ---- Ask AI ----

aiRoutes.get('/threads', c => c.json(listThreads(c.req.query('search'))))
aiRoutes.get('/threads/:id', c => c.json(runViews(getThread(c.req.param('id')))))
aiRoutes.patch('/threads/:id', async c => { updateThread(c.req.param('id'), await body(c, z.object({ title: z.string().max(200), pinned: z.boolean() }).partial())); return c.json({ ok: true }) })
aiRoutes.delete('/threads/:id', c => { deleteThread(c.req.param('id')); return c.json({ ok: true }) })
aiRoutes.post('/threads/:id/restore', c => { restoreThread(c.req.param('id')); return c.json({ ok: true }) })
/** What Ask AI would see on a screen, for its chip and suggestions. */
aiRoutes.get('/screen', c => { const { label, ideas = [] } = lookAt(c.req.query('path') ?? '/'); return c.json({ label, ideas }) })
aiRoutes.post('/chat', async c => {
  const input = await body(c, z.object({
    threadId: id.nullish(), message: z.string().max(60_000), context: z.object({ path: z.string().max(4000) }).partial().optional(),
    model: modelChoice.optional(), fileIds: z.array(id).max(20).optional(), replaces: id.nullish(),
  }))
  const events: { event: string; data: string }[] = []
  let wake = () => {}
  const push = (event: string, data: unknown) => { events.push({ event, data: JSON.stringify(data) }); wake() }
  // Started before the stream, so "not connected" and "paused" are ordinary errors.
  const { run, finished } = startChat(input, {
    onText: delta => push('text', { delta }),
    onStep: step => { push('step', step); if (step.type === 'tool' && step.name === 'open_screen' && step.status === 'done') push('open', { path: step.input.path }) },
  })
  let over = false
  finished.then(r => { push('done', runViews([r])[0]); void afterAnswer(r) }, (err: AppError) => push('error', { error: err.message, code: err.code ?? 'ai_failed', data: err.data })).finally(() => { over = true; wake() })
  return streamSSE(c, async stream => {
    await stream.writeSSE({ event: 'start', data: JSON.stringify({ runId: run.id, threadId: run.threadId }) })
    while (!stream.aborted) {
      const next = events.shift()
      if (next) await stream.writeSSE(next)
      else if (over) break
      else await new Promise<void>(resolve => { wake = resolve; setTimeout(resolve, 15_000) })
    }
  })
})

// ---- Helpers ----

aiRoutes.post('/listen', async c => c.json(await listen(await body(c, z.object({ audio: z.base64().min(1).max(Math.ceil(MOST.bytes / 3) * 4, TOO_LONG), mime: z.string().max(100), seconds: z.number().min(0).max(MOST.seconds + 5, TOO_LONG) })))))
aiRoutes.post('/reply', async c => c.json(await draftReply(await body(c, z.object({ contactId: id, channel: z.enum(['sms', 'email']), instruction: z.string().max(5000).optional() })))))
aiRoutes.post('/rewrite', async c => { const { text, how } = await body(c, z.object({ text: z.string().min(1).max(20_000), how: z.string().trim().min(1).max(1000) })); return c.json(await rewrite(text, how)) })
aiRoutes.post('/about', async c => { const { website, text } = await body(c, z.object({ website: z.string().trim().min(1).max(500), text: z.string().max(20_000).optional() })); return c.json(await writeAbout(website, text)) })
aiRoutes.post('/action', async c => c.json({ result: await runAction(await body(c, z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()), contactId: id.nullish() }))) }))
aiRoutes.get('/brief/:contactId', c => c.json(getBrief(c.req.param('contactId'))))
aiRoutes.post('/brief/:contactId', async c => c.json(await writeBrief(c.req.param('contactId'))))
aiRoutes.post('/updates/:contactId', async c => c.json(await suggestUpdates(c.req.param('contactId'))))
aiRoutes.post('/morning', async c => c.json(await morningText()))
aiRoutes.post('/workflow-draft', async c => {
  const input = await body(c, z.object({ prompt: ask, graph: z.object({ triggers: z.array(z.looseObject({})), steps: z.array(z.looseObject({})) }).optional(), list: z.boolean().optional(), model: modelChoice.optional() }))
  return c.json(await draftWorkflow({ prompt: input.prompt, graph: input.graph as WorkflowGraph | undefined, list: input.list, model: input.model }))
})
