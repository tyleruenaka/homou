import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { FakeCloudflare } from './cloud-fake.ts'

const { db, domains, mailboxes, sites } = await import('../server/db/index.ts')
const { setAccount } = await import('../server/lib/settings.ts'), { connectCloud, publicPage } = await import('../server/providers/cloud.ts')
const { own, timing, useFakeCloudflare } = await import('../server/providers/cloud-setup.ts'), { setSetting, removeSetting } = await import('../server/lib/settings.ts')
const { buyDomain } = await import('../server/services/domains.ts'), { createSite, getSite, updatePage } = await import('../server/services/sites.ts'), { publishSite } = await import('../server/services/site-publish.ts')
const { keysOf, saveKeys } = await import('../server/providers/mailbox-keys.ts')
const { outside, takeDown } = await import('../server/services/take-down.ts')

const fake = await new FakeCloudflare().start(), account = fake.addAccount('Acme')
beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  useFakeCloudflare(fake.url)
  Object.assign(timing, { retry: 1, look: 1, looks: 3, push: 5, refresh: 5, request: 2_000 })
  setAccount({ businessName: 'Acme Studio', ownerName: 'Robin Reed', ownerEmail: 'robin@example.com', ownerPhone: '+14155550123', address: '12 Main St, Austin, TX 78701' })
  await connectCloud(fake.addToken([account]))
  const { id } = createSite({ name: 'Roofs' })
  updatePage(id, getSite(id).pages.find(p => p.path === '/')!.id, { html: '<section data-section="text" data-look="plain" class="section-space"><div class="wrap"><h1>Roofs</h1></div></section>' })
  await publishSite(id)
  await buyDomain({ name: 'roofs-example.com', years: 1, autoRenew: true, person: { name: 'Robin Reed', organization: 'Acme Studio', email: 'robin@example.com', phone: '(415) 555-0123', street: '12 Main St', city: 'Austin', state: 'TX', postal: '78701', country: 'US' }, firstCents: 1044, renewCents: 1044, currency: 'USD', siteId: null })
  await vi.waitFor(() => expect(db.select().from(domains).get()?.state?.bought).toBeTruthy())
})
afterAll(() => fake.stop())

describe('taking down what a workspace has outside', () => {
  it('says what goes, by name', () => {
    expect(outside()).toEqual({ goes: ['The website Roofs', 'Your booking pages, forms and website chat'], stays: ['roofs-example.com at Cloudflare, which may renew every year.'] })
  })
  it('stops and says why when Cloudflare refuses, and can be tried again', async () => {
    fake.apiTrouble = () => 500
    await expect(takeDown(false)).rejects.toMatchObject({ code: 'left_behind', message: expect.stringMatching(/still here.*Roofs: /) })
    expect([publicPage() !== null, outside().goes.length]).toEqual([true, 2])
    fake.apiTrouble = null
    await takeDown(false)
    expect([publicPage(), outside().goes, db.select().from(domains).all(), db.select().from(sites).all().filter(s => s.live)]).toEqual([null, [], [], []])
    expect([...account.workers.keys()]).toEqual([])
  })
  it('lets go of a mailbox that is not at Google, with its password', async () => {
    db.insert(mailboxes).values({ id: 'box', email: 'robin@fastmail.example.com', provider: 'smtp', config: { smtp: { host: 'smtp.example.com', port: 465, user: 'robin' } } } as typeof mailboxes.$inferInsert).run()
    saveKeys('box', { smtpPass: 'made-up' })
    expect(outside().goes).toEqual(['The connection to robin@fastmail.example.com'])
    await takeDown(false)
    expect([outside().goes, keysOf('box').smtpPass]).toEqual([[], undefined])
  })
  it('has nothing to say when nothing is left', async () => { await expect(takeDown(false)).resolves.toBeUndefined() })
  it('finds its own things under the name from before, once it took the place of the first one', () => {
    expect(own()).toBe('')
    setSetting('workspace_was', 'abcd1234')
    expect(own()).toBe('-abcd1234')
    removeSetting('workspace_was')
  })
})
