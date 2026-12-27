import { beforeEach, expect, it, vi } from 'vitest'
import type { ConnectionCard } from '../shared/connections.ts'
import { nextFreeDay, type HostUsage } from '../shared/host.ts'

const { jobs, now } = vi.hoisted(() => ({ jobs: [] as string[], now: { usage: null as HostUsage | null } }))
vi.mock('../server/host/usage.ts', () => ({ usage: () => now.usage }))
vi.mock('../server/lib/ticker.ts', async original => ({ ...await original<object>(), every: (_: number, name: string) => { jobs.push(name); return async () => {} } }))
const { sqlite } = await import('../server/db/index.ts')
const { onChanged } = await import('../server/lib/bus.ts')
const { connectionCards, watchFreeDay } = await import('../server/services/connection-tests.ts')

const card = () => connectionCards().find(c => c.key === 'cloud') as ConnectionCard, bell = () => sqlite.prepare('select title, link from notifications').all()
const used = (share: number) => { now.usage = { share, until: nextFreeDay() } }
beforeEach(() => { vi.stubEnv('CRM_HOST', 'cloudflare'); sqlite.exec('delete from notifications') })

it('warns on the card from 80 percent of the free day, with the same words all day', () => {
  used(0.79)
  expect(card()).toMatchObject({ state: 'on', problem: null })
  used(0.8)
  const { problem } = card()
  expect(problem).toMatchObject({ text: expect.stringMatching(/nearly used up.*starts again at [45]:00\sPM\./), fix: { url: expect.stringMatching(/^https:\/\/dash\.cloudflare\.com\//) } })
  used(0.97)
  expect(card().problem).toEqual(problem)
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 26, 6) })
  used(0.9)
  const evening = card().problem
  vi.setSystemTime(Date.UTC(2026, 11, 26, 9))
  expect(card().problem).toEqual(evening)
  vi.useRealTimers()
  now.usage = null
  expect(card().problem).toBeNull()
})
it('puts one line under the bell on such a day, and another one on the next', async () => {
  const news: string[] = [], off = onChanged(topics => news.push(...topics))
  used(0.5); watchFreeDay()
  expect(bell()).toEqual([])
  used(0.85); watchFreeDay(); watchFreeDay()
  await vi.waitFor(() => expect(news).toContain('connections'))
  off()
  expect(bell()).toEqual([{ title: 'Your CRM may stop for today', link: '/settings/connections#cloud' }])
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 86_400_000 })
  used(0.01); watchFreeDay()
  used(0.9); watchFreeDay()
  expect(bell()).toHaveLength(2)
  vi.useRealTimers()
})
it('is looked at every minute, and the page of the online copy says how much of it is gone', async () => {
  const { startWork } = await import('../server/start.ts'), { hostRoutes } = await import('../server/routes/host.ts')
  startWork()
  expect(jobs).toContain('free day at Cloudflare')
  used(0.42)
  expect(await (await hostRoutes.request('/')).json()).toMatchObject({ online: true, usage: { share: 0.42 } })
})
