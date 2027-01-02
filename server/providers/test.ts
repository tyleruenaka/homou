import { getSetting } from '../lib/settings.ts'
import type { MessageProvider } from './index.ts'

/** Practice mode: messages are saved and marked "practice", and nothing leaves this computer. */
export const testProvider: MessageProvider = {
  name: 'practice',
  connected: () => getSetting<boolean>('practice_mode') === true,
  from: () => 'practice',
  send: async message => {
    if (message.body.includes('[fail]')) throw new Error('Practice failure')
    return { providerId: crypto.randomUUID(), threadId: message.threadId || crypto.randomUUID(), simulated: true }
  },
}
