import { setTimeout as sleep } from 'node:timers/promises'
import { startAi } from './ai/index.ts'
import { sqlite } from './db/index.ts'
import { countOthers, usage } from './host/usage.ts'
import { backupIfDue } from './lib/backup.ts'
import { eventsSettled } from './lib/bus.ts'
import { duty, onDuty } from './lib/duty.ts'
import { WORKSPACE } from './lib/paths.ts'
import { every, jobsGoing } from './lib/ticker.ts'
import { startProviders } from './providers/start.ts'
import { endFollowing } from './services/assign.ts'
import { forgetOld } from './services/audit.ts'
import { releaseAppointments, tellAppointments } from './services/calendars.ts'
import { releaseResults, tellResults } from './services/call-results.ts'
import { watchFreeDay } from './services/connection-tests.ts'
import { sweepFiles } from './services/files.ts'
import { lookInDownloads } from './services/leads.ts'
import { startMany } from './services/many.ts'
import { deliverDue, recoverStuck } from './services/messages.ts'
import { finishLeaving } from './services/leave.ts'
import { keepInStep } from './services/logins.ts'
import { sendNotices } from './services/notices.ts'
import { releaseMoves, tellMoves } from './services/opportunities.ts'
import { startPush } from './services/push.ts'
import { remind } from './services/reminders.ts'
import { inStep, lastSync, share, startSync } from './services/sync.ts'
import { emptyWhenDue } from './services/trash.ts'
import { usageElsewhere } from './services/workspaces.ts'
import { startWorkflows } from './workflows/index.ts'
import { startSender } from './workflows/sender.ts'

/** Everything the CRM does by itself. The same on a computer (index.ts) and online (host/online.ts), once that copy is the CRM. */
export function startWork() {
  // First, because it knows whether this computer does the work or another one.
  startSync()
  onDuty(recoverStuck)
  startWorkflows()
  startAi()
  startProviders()
  startSender()
  every(5_000, 'scheduled messages', deliverDue, { quiet: true })
  startMany()
  onDuty(tellResults)
  // Nobody can take these back any more after a start, and the automations are listening by now.
  tellMoves()
  tellAppointments()
  every(15_000, 'reminders', () => remind(), { quiet: true })
  every(60_000, 'news for teammates', () => sendNotices(), { quiet: true })
  startPush()
  every(60_000, 'whoever left the team', finishLeaving)
  void every(60_000, 'logins of other workspaces', keepInStep, { everywhere: true })()
  if (!WORKSPACE) every(60_000, 'Supabase of all workspaces', () => share(), { everywhere: true })
  if (process.env.CRM_HOST === 'cloudflare' && !WORKSPACE) every(60_000, 'free day at Cloudflare', async () => { if (usage()) countOthers(await usageElsewhere()); watchFreeDay() }, { quiet: true })
  if (!process.env.CRM_HOST) every(3_000, 'downloads folder', lookInDownloads, { everywhere: true })
  void every(3_600_000, 'backup', backupIfDue, { everywhere: true })()
  // Another computer may have brought somebody back while this one was off.
  every(10 * 60_000, 'deleted for 30 days', () => inStep() && emptyWhenDue())
  every(10 * 60_000, 'followers whose time is over', () => endFollowing())
  void every(6 * 3_600_000, 'file cleanup', sweepFiles, { everywhere: true })()
  void every(24 * 3_600_000, 'old lines of the team log', () => { forgetOld() }, { everywhere: true })()
}

/** Whatever waited for an Undo counts now. */
export function release() {
  releaseMoves()
  releaseAppointments()
  releaseResults()
}
/** In the middle of going out. Twilio has those with a number already, and carries them by itself. */
export const goingOut = sqlite.prepare(`select 1 from all_messages where status = 'sending' and provider_id is null and created_at > ? limit 1`)
const thinking = sqlite.prepare(`select 1 from ai_runs where status = 'running' limit 1`)
/** How long a message may take to get out, and an agent to finish its sentence. */
export const patience = { message: 120_000, agent: 60_000 }
/**
 * Brings everything to its end before this copy goes to sleep. Nothing new begins (duty.closing), what is on its way to somebody gets there, and what follows
 * from it is still written down. What takes longer than that is dealt with like after a crash: marked as failed, for a person to look at.
 */
export async function standStill() {
  duty.closing = true
  release()
  for (const from = Date.now(); ; await sleep(100)) {
    await Promise.race([eventsSettled(), sleep(1_000)])
    const waited = Date.now() - from
    if (waited < patience.message && goingOut.get(from - 600_000)) continue
    if (waited < patience.agent && (jobsGoing() || duty.busy || thinking.get())) continue
    break
  }
  // What other computers share goes up while this one still may.
  await Promise.race([lastSync(), sleep(10_000)])
}
