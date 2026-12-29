import { and, eq, lte, or } from 'drizzle-orm'
import { agents, db, messages, workflowRuns } from '../db/index.ts'
import { ai } from '../lib/ai-hooks.ts'
import { getAccount } from '../lib/settings.ts'
import { listSummaries } from '../workflows/store.ts'

/** Whether anything goes out by itself between now and then, so the Mac app knows if this computer may fall asleep. */
export function somethingBefore(until: number, now = Date.now()): boolean {
  if (db.select({ id: messages.id }).from(messages).where(and(eq(messages.status, 'scheduled'), lte(messages.scheduledAt, until))).limit(1).get()) return true
  if (db.select({ id: workflowRuns.id }).from(workflowRuns).where(or(and(eq(workflowRuns.status, 'waiting'), lte(workflowRuns.resumeAt, until)), and(eq(workflowRuns.status, 'active'), eq(workflowRuns.test, false)))).limit(1).get()) return true
  const { timezone } = getAccount()
  if (db.select({ trigger: agents.trigger }).from(agents).where(eq(agents.enabled, true)).all().some(a => a.trigger.type === 'schedule' && ai.lastDue(a.trigger.schedule, until, timezone) > now)) return true
  return listSummaries().some(w => w.nextSendAt != null && w.nextSendAt <= until)
}
