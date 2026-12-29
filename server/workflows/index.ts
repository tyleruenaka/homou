import { onEvent } from '../lib/bus.ts'
import { onDuty } from '../lib/duty.ts'
import { every } from '../lib/ticker.ts'
import { onSignedIn } from '../services/accounts.ts'
import { onComputer } from '../services/pages.ts'
import { checkClock, resetClock } from './clock.ts'
import { recoverRuns, tick } from './engine.ts'
import { onCrmEvent } from './events.ts'
import { letGo } from './waiting-research.ts'

export { createWorkflow, listWorkflows } from './store.ts'

/** Picks up what was going before the CRM closed, then keeps going. */
export function startWorkflows() {
  onDuty(recoverRuns)
  onEvent(onCrmEvent)
  onDuty(resetClock)
  onComputer(letGo)
  onSignedIn(letGo)
  every(3_000, 'workflows', () => tick())
  every(20_000, 'workflow clock', () => checkClock())
}
