import { vi } from 'vitest'

vi.stubEnv('UPDATES', 'between')
await import('./updates.test.ts')
