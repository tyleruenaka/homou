import type { Online } from '../../server/host/online.ts'

/** What the object starts, one piece after the other. The CRM itself is only loaded once its data is up to date. */
export { again } from './usage.ts'
export { bringUpToDate, mark } from './update.ts'
export { goBack } from './restore.ts'
export { running } from './ticker.ts'
export const online = async (given: { restart: () => void }): Promise<Online> => (await import('../../server/host/online.ts')).online(given)
