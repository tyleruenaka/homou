import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { WorkflowBranch, WorkflowStep } from '../shared/types.ts'
import { db, mailboxes } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { addPeople } from '../server/workflows/people.ts'
import { publish, saveWorkflow } from '../server/workflows/store.ts'
import { at, box, clean, fakeProvider, flow, HOUR, local, person, run, world, ZONE } from './campaign-world.ts'

vi.mock('../server/providers/google-sync.ts', async original => ({
  ...await original<object>(), refreshMailbox: (id: string) => world.refresh(id),
  accountHealth: (id: string) => ({ connected: !world.offline.has(id), lastSyncAt: null, problem: null }),
}))
vi.mock('../server/providers/index.ts', async original => {
  const real = await original<typeof import('../server/providers/index.ts')>()
  return { ...real, emailProvider: (c: { sample: boolean }, id?: string | null) => (c.sample || !db.select().from(mailboxes).all().length ? real.emailProvider(c as { sample: boolean }) : fakeProvider(id ?? 'main')), providerFor: (m: any, c: any) => (c.sample || m.provider === 'practice' || m.channel === 'sms' ? real.providerFor(m, c) : fakeProvider(m.mailboxId ?? 'main')) }
})
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async () => true }))

const NINE = at(2027, 6, 7, 9)
beforeAll(() => { seed() })
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(2027, 6, 7, 8)); setAccount({ timezone: ZONE, ownerName: 'Sam Reed' }); setSetting('practice_mode', true); clean() })
afterEach(() => { vi.useRealTimers() })

const s = (id: string, config: Record<string, any> = {}, branches?: WorkflowBranch[]): WorkflowStep => ({ id, type: id.replace(/_\d+$/, ''), config, ...(branches && { branches }) })
const b = (id: string, steps: WorkflowStep[] = [], conditions?: { field: string; op: string; value?: unknown }[]): WorkflowBranch => ({ id, name: id, steps, ...(conditions && { filters: { match: 'all', conditions } }) } as WorkflowBranch)
const mail = (n: number, config: Record<string, any> = {}) => s(`send_email_${n}`, { subject: `Subject ${n}`, html: `<p>Email ${n} for {{firstName}}</p>`, thread: 'new', ...config })
const pause = (amount: number, unit = 'days', n = 1) => s(`wait_${n}`, { mode: 'duration', duration: { amount, unit } })
const later = (n: number, config = {}) => mail(n, { thread: 'reply', html: `<p>Email ${n}</p>`, ...config })
const about = (steps: WorkflowStep[]) => checkWorkflow(flow(steps).id).warnings.filter(p => /hour after/.test(p.message)).map(p => [p.stepId, p.message])

it('says before it is turned on that emails without a wait in between reach the same person on one morning', async () => {
  box('a')
  const p = person(), steps = [mail(1), later(2), later(3)], w = flow(steps)
  await addPeople(w.id, { contactIds: [p.id] })
  expect(about(steps)).toEqual([['send_email_2', 'Email 2 and Email 3 go out about an hour after the email before. Put a wait of a few days in front of each']])
  publish(w.id)
  await run(NINE + 3 * HOUR)
  expect(world.sent.map(x => local(x.at).getHours())).toEqual([9, 10, 11])
})
it('says nothing when something in between takes time, on every path', () => {
  box('a')
  const yes = [{ field: 'emails.send_email_1.answered', op: 'is_true' }]
  expect(about([mail(1), pause(3), later(2), pause(3, 'days', 2), later(3)])).toEqual([])
  expect(about([mail(1), s('wait_reply_1', { timeout: { amount: 3, unit: 'days' } }, [b('replied'), b('timeout', [later(2)])])])).toEqual([])
  expect(about([mail(1), s('if_else_1', {}, [b('yes', [pause(2), later(2)], yes), b('none', [later(3)])]), later(4)]).map(x => x[1])).toEqual(['Email 3 and Email 4 go out about an hour after the email before. Put a wait of a few days in front of each'])
  expect(about([mail(1), s('if_else_1', {}, [b('yes', [s('end_1')], yes), b('none', [pause(2)])]), later(2)])).toEqual([])
})
it('says before a list is turned on that the everyday mailbox takes part, and leaves it out with one click', () => {
  box('main', { email: 'sam@example.com' })
  const said = (id: string) => checkWorkflow(id).warnings.find(p => /everyday mailbox/.test(p.message)), alone = flow([mail(1)])
  expect(said(alone.id)).toBeUndefined()
  box('a')
  const w = flow([mail(1)]), fix = said(w.id)!.fix!
  expect([said(w.id)!.message.split(' ')[0], fix]).toEqual(['sam@example.com', { label: 'Leave it out', settings: { email: { mailboxes: ['a'] } } }])
  expect([said(saveWorkflow(w.id, { settings: fix.settings }).id), said(flow([mail(1)], { sending: { includeCustomers: true } }).id)]).toEqual([undefined, undefined])
})
