import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { modelChoice } from '../ai/companies.ts'
import { writeEmail } from '../ai/email-write.ts'
import type { PeopleInput, PeopleQuery, StatsRange } from '../../shared/campaigns.ts'
import { peopleInput, peoplePatch } from '../../shared/inputs.ts'
import { ALL_TIME, periodFrom } from '../../shared/metrics.ts'
import type { WorkflowRun } from '../../shared/types.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { body, num } from '../lib/http.ts'
import { getAccount } from '../lib/settings.ts'
import { automationStats } from '../services/automation-stats.ts'
import { cameFrom, reportAll } from '../services/email-report.ts'
import { todayIn } from '../services/metrics.ts'
import { letGo } from '../workflows/boxes.ts'
import { changesOf, checkWorkflow } from '../workflows/check.ts'
import { previewStep, testStep } from '../workflows/email.ts'
import { testNotification } from '../workflows/notify.ts'
import { retry } from '../workflows/engine.ts'
import { addPeople, listActivity, listPeople, personsOf, removePeople, updatePeople } from '../workflows/people.ts'
import { nudge } from '../workflows/sender.ts'
import { finish, getRun, listRuns, runWithLogs } from '../workflows/runs.ts'
import { doer } from '../workflows/team.ts'
import { counts, createWorkflow, deleteWorkflow, duplicateWorkflow, listSummaries, pauseWorkflow, publish, saveWorkflow, summaryOf, testWorkflow, unpublish, workflowInput, type WorkflowInput } from '../workflows/store.ts'

const ok = { ok: true }, id = z.string().min(1).max(64)
const query = (c: Context) => Object.fromEntries(Object.entries(c.req.query()).filter(([, v]) => v))
/** A name from the date menu, two days, or only one of them. Nothing is all time. */
function range(c: Context): StatsRange {
  const { from, to, range } = query(c), period = periodFrom({ range, from, to }, todayIn(getAccount().timezone))
  if (period) return period
  if (range && range !== ALL_TIME) throw new AppError('Pick dates from the menu', { code: 'invalid' })
  for (const day of [from, to]) if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)))) throw new AppError(`"${day}" is not a day`)
  return { from, to }
}
const email = z.object({ stepId: id, wordingId: id, personId: id.optional() })

export const workflowsRoutes = new Hono()
const r = workflowsRoutes

r.get('/', c => c.json(listSummaries()))
r.post('/', async c => c.json(createWorkflow(await body(c, workflowInput.required({ name: true })) as WorkflowInput)))
r.get('/email-stats', c => c.json(reportAll(range(c), c.req.query('kind') === 'all' ? 'all' : 'campaigns')))
r.post('/write', async c => c.json(await writeEmail(await body(c, z.object({ workflowId: id, stepId: id, prompt: z.string().trim().min(1, 'Say who it is for and why').max(5_000), model: modelChoice.optional() })))))

r.get('/contact/:contactId', c => c.json(personsOf(c.req.param('contactId'))))
/** The automation an opportunity or an appointment came from. */
r.get('/source/:recordId', c => c.json(cameFrom(c.req.param('recordId'))))
r.get('/runs/:runId', c => c.json(runWithLogs(c.req.param('runId'))))
r.post('/runs/:runId/stop', c => {
  const run = getRun(c.req.param('runId'))
  if (!run) throw notFound('Run')
  finish(run, 'removed', `${doer()} stopped it`)
  return c.json(ok)
})
r.post('/runs/:runId/retry', async c => {
  const id = c.req.param('runId')
  await retry(id)
  const { logs: _logs, ...run } = runWithLogs(id)
  return c.json(run)
})

r.get('/:id', c => c.json(summaryOf(c.req.param('id'))))
r.patch('/:id', async c => c.json(saveWorkflow(c.req.param('id'), await body(c, workflowInput.omit({ list: true })) as Partial<WorkflowInput>)))
r.delete('/:id', c => { deleteWorkflow(c.req.param('id')); return c.json(ok) })
r.post('/:id/duplicate', c => c.json(duplicateWorkflow(c.req.param('id'))))

r.get('/:id/check', c => c.json(checkWorkflow(c.req.param('id'), c.req.query('practice') === 'true')))
r.get('/:id/changes', c => c.json(changesOf(c.req.param('id'))))
r.post('/:id/publish', async c => { const w = publish(c.req.param('id'), await body(c, z.object({ practice: z.boolean(), people: z.enum(['move', 'stay']), finished: z.boolean() }).partial())); nudge(); return c.json(w) })
r.post('/:id/pause', c => c.json(pauseWorkflow(c.req.param('id'))))
r.post('/:id/unpublish', async c => c.json(unpublish(c.req.param('id'), (await body(c, z.object({ stopRuns: z.boolean().default(false) }))).stopRuns)))

r.get('/:id/counts', c => c.json(counts(c.req.param('id'))))
r.get('/:id/stats', c => c.json(automationStats(c.req.param('id'), range(c))))
r.get('/:id/activity', c => c.json(listActivity(c.req.param('id'), { type: c.req.query('type'), personId: c.req.query('personId'), before: num(c, 'before'), limit: num(c, 'limit') })))

r.get('/:id/people', c => {
  const { ids, ...q } = query(c)
  return c.json(listPeople(c.req.param('id'), { ...q, ids: ids?.split(','), limit: Math.min(num(c, 'limit') ?? 100, 500), offset: num(c, 'offset') } as PeopleQuery))
})
r.post('/:id/people', async c => { const done = await addPeople(c.req.param('id'), await body(c, peopleInput) as PeopleInput); nudge(); return c.json(done) })
r.post('/:id/people/update', async c => c.json({ changed: updatePeople(c.req.param('id'), await body(c, peoplePatch)) }))
r.post('/:id/people/remove', async c => c.json({ removed: removePeople(c.req.param('id'), (await body(c, z.object({ ids: z.array(id).min(1).max(100_000) }))).ids) }))
r.post('/:id/mailboxes/:mailboxId/let-go', c => c.json({ people: letGo(c.req.param('id'), c.req.param('mailboxId')) }))

r.post('/:id/preview', async c => c.json(previewStep(c.req.param('id'), await body(c, email))))
r.post('/:id/test-email', async c => c.json(await testStep(c.req.param('id'), await body(c, email.extend({ to: z.string().max(320) })))))
r.post('/:id/test-notification', async c => c.json(await testNotification(c.req.param('id'), await body(c, z.object({ stepId: id, contactId: id.optional() })))))
r.post('/:id/test', async c => { const { contactId, stepId } = await body(c, z.object({ contactId: z.string(), stepId: z.string().optional() })); return c.json(await testWorkflow(c.req.param('id'), contactId, stepId)) })
r.get('/:id/runs', c => c.json(listRuns(c.req.param('id'), c.req.query('status') as WorkflowRun['status'] | undefined, c.req.query('stepId'))))
