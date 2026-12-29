import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { connectionCards } from '../server/services/connection-tests.ts'
import { seed } from '../server/db/seed.ts'
import { AppError } from '../server/lib/errors.ts'
import { inside, keeper } from '../server/lib/inside.ts'
import { masterKey } from '../server/lib/seal.ts'
import { connect, makeRoom, share, status, syncByHand } from '../server/services/sync.ts'
import { useFakeSupabase } from '../server/sync/supabase.ts'
import { FakeSupabase } from './supabase-fake.ts'

const fake = await new FakeSupabase().start(), CAFE = 'cafecafe', BOATS = 'boatboat'
let project: Awaited<ReturnType<FakeSupabase['addProject']>>
beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  masterKey()
  seed()
  project = await fake.addProject()
  useFakeSupabase(fake.url, { lookMs: 1 })
  inside.reach = async () => Response.json({ ok: true })
  await connect({ token: fake.addToken(), ref: project.ref })
  await vi.waitFor(async () => expect((await syncByHand()).phase).toBe('live'), { timeout: 30_000 })
}, 60_000)
afterAll(() => fake.stop())
async function madeElsewhere(id: string, businessName: string) {
  await makeRoom(id)
  await fake.byHand(project, `insert into crm_${id}.settings (key, value, secret, updated_at) values ('account', '${JSON.stringify({ businessName })}', false, 1)`)
  await fake.byHand(project, `update crm_${id}._meta set complete = true where one`)
}

it('names the workspaces that find no room online, with what to do, until there is room', async () => {
  const made: string[] = [], { make, ids } = keeper, why = 'The free plan has room for one workspace. Choose the other one.', full = async () => { throw new AppError(why, { status: 409, code: 'no_room' }) }
  Object.assign(keeper, { make: full, ids: () => made })
  try {
    await madeElsewhere(CAFE, 'Harbor Cafe')
    await share(true)
    expect(status().problem).toEqual({ fix: null, quiet: true, message: `Harbor Cafe was made on another computer and cannot come online yet. ${why} Then it comes by itself.` })
    expect(connectionCards().find(c => c.key === 'supabase')!.problem).toMatchObject({ text: expect.stringContaining('Harbor Cafe'), quiet: true })
    await madeElsewhere(BOATS, 'Boats')
    await share(true)
    expect(status().problem!.message).toMatch(/^Boats and Harbor Cafe were made on another computer .* Then they come by themselves\.$/)
    keeper.make = async id => { made.push(id) }
    await share(true)
    expect([made, status().problem]).toEqual([[BOATS, CAFE], null])
  } finally { Object.assign(keeper, { make, ids }) }
}, 60_000)
