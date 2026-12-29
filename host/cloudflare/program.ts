import type { Online } from '../../server/host/online.ts'
import { place } from './place.ts'
import { usage } from './usage.ts'

/** What the object starts, one piece after the other. The CRM itself is only loaded once its data is up to date. */
export { again } from './usage.ts'
export { bringUpToDate, mark } from './update.ts'
export { goBack } from './restore.ts'
export { running } from './ticker.ts'
const NO_ROOM = 'The free plan of Cloudflare has room for one workspace. Choose the plan "Workers Paid" there, which is $5 a month, then open Homou on the computer you put it online from and choose "I have the $5 plan now" in the menu next to "Bring it back to this computer".'
export const online = async (restart: () => void): Promise<Online> => (await import('../../server/host/online.ts')).online({ restart, reach: place.reach, noRoom: () => (usage() ? NO_ROOM : null) })
