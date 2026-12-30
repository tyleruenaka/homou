import { afterAll, beforeAll, expect, it } from 'vitest'
import { onTopics } from '../server/lib/bus.ts'
import { setAccount } from '../server/lib/settings.ts'
import { connectCloud, disconnectCloud } from '../server/providers/cloud.ts'
import { timing, useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { domainsView } from '../server/services/domains.ts'
import { FakeCloudflare } from './cloud-fake.ts'

let fake: FakeCloudflare
const heard: string[] = []
beforeAll(async () => { fake = await new FakeCloudflare().start(); useFakeCloudflare(fake.url); Object.assign(timing, { look: 5, looks: 5 }); setAccount({ businessName: 'Butter Lane Bakery' }); onTopics(topics => { heard.push(...topics) }) })
afterAll(() => fake.stop())

it('asks again what may be bought when Cloudflare is connected or taken off', async () => {
  const account = fake.addAccount('Rosie')
  expect(await domainsView()).toMatchObject({ connected: false, rights: { buy: false } })
  await connectCloud(fake.addToken([account]), account.id)
  await expect.poll(() => heard).toContain('domains')
  expect(await domainsView()).toMatchObject({ connected: true, rights: { dns: true, buy: true } })
  heard.length = 0
  await disconnectCloud(false)
  await expect.poll(() => heard).toContain('domains')
  expect(await domainsView()).toMatchObject({ connected: false })
})
