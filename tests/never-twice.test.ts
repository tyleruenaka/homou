import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { SettingsPatch, WorkflowStep } from '../shared/types.ts'
import { app } from '../server/app.ts'
import { db, mailboxes, messages } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { onEvent } from '../server/lib/bus.ts'
import { setAccount } from '../server/lib/settings.ts'
import { inAccount, pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { checkGoogle } from '../server/providers/google-sync.ts'
import { createContact } from '../server/services/contacts.ts'
import { dns, listMailboxes, updateMailbox } from '../server/services/mailboxes.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { block } from '../server/services/never-email.ts'
import { addTag, resolveTag } from '../server/services/tags.ts'
import { addPeople, updatePeople } from '../server/workflows/people.ts'
import { createWorkflow, pauseWorkflow, publish } from '../server/workflows/store.ts'
import { FakeGoogle, googleError } from './google-fake.ts'
import { at, flow, leadOf, MIN, restart, tick, ZONE } from './campaign-world.ts'

/** What really leaves for Google when the line goes dead, the CRM closes or something happens in between. Nothing is replaced but Google itself. */
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async () => true }))
const fake = await new FakeGoogle().start(), ann = fake.add('ann@work-one.test')
const go = async (ms: number) => { vi.setSystemTime(ms); await tick() }
const run = async (until: number, every = MIN) => { while (Date.now() < until) await go(Math.min(until, Date.now() + every)) }
const NEAR = { retryMs: 1, requestMs: 3000, sendMs: 3000, lookupMs: 1, paceMs: 0 }
let n = 0
const person = () => createContact({ firstName: `P${++n}`, email: `p${n}@client${n}.test`, type: 'cold' })
const mail = (k: number, config: Record<string, unknown> = {}): WorkflowStep => ({ id: `mail_${k}`, type: 'send_email', config: { subject: `Subject ${k}`, html: `<p>Email ${k}</p>`, thread: 'new', ...config } })
const wait = (amount: number, unit = 'days'): WorkflowStep => ({ id: `wait_${amount}${unit}`, type: 'wait', config: { mode: 'duration', duration: { amount, unit } } })
async function start(steps: WorkflowStep[], who: { id: string }[], settings: SettingsPatch = {}) { const w = flow(steps, settings); await addPeople(w.id, { contactIds: who.map(p => p.id) }); return publish(w.id) }
const to = (p: { email: string | null }) => ann.sent().filter(m => ann.header(m.id, 'To') === p.email).map(m => ann.header(m.id, 'Subject'))

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(2027, 6, 7, 8))
  seed(); setAccount({ timezone: ZONE, ownerName: 'Sam Reed' })
  pointAtFakeGoogle(fake.url, NEAR)
  dns.txt = async () => []; dns.mx = async () => []
  onEvent(onCrmEvent); onEvent(onAnswer)
  await fake.setUp(app); await fake.signIn(app, {}, ann)
  db.update(mailboxes).set({ gapMin: 1, rampUp: false }).run()
})
afterAll(() => { fake.stop(); vi.useRealTimers() })
beforeEach(() => { ann.calm(); fake.onCall = null; pointAtFakeGoogle(fake.url, NEAR); restart() })

it('sends once when Gmail takes an email, the answer is lost, and Sent cannot be looked at', async () => {
  let day = 7
  for (const why of ['no internet', 'too many requests', 'signed out'] as const) {
    vi.setSystemTime(at(2027, 6, day, 9))
    const p = person(), w = await start([mail(1), wait(1), mail(2, { thread: 'reply' })], [p])
    // Gmail files it, and from that moment on nothing gets through.
    ann.trouble(/POST \/upload/, 'act then drop')
    fake.onCall = key => {
      if (!key.startsWith('POST /upload')) return
      fake.onCall = null
      if (why === 'no internet') pointAtFakeGoogle('http://127.0.0.1:59871', NEAR)
      if (why === 'too many requests') ann.trouble(/GET \/gmail\/messages/, googleError(429, 'rateLimitExceeded'), 40)
      if (why === 'signed out') setImmediate(() => ann.signOut())
    }
    await run(at(2027, 6, day, 9, 20))
    expect([why, to(p).length]).toEqual([why, 1])
    ann.calm(); pointAtFakeGoogle(fake.url, NEAR)
    if (why === 'signed out') await fake.signIn(app, { account: listMailboxes()[0].id }, ann)
    await run(at(2027, 6, day, 12))
    expect([why, to(p)]).toEqual([why, ['Subject 1']])
    vi.setSystemTime(at(2027, 6, day + 1, 8, 55)); await run(at(2027, 6, day + 1, 10))
    expect([why, to(p), leadOf(w.id, p.id).status]).toEqual([why, ['Subject 1', 'Re: Subject 1'], 'done'])
    day += 7
  }
})

it('finds an email that left among everything sent since, also when Gmail gave it another ID', async () => {
  vi.setSystemTime(at(2027, 7, 5, 9))
  ann.rewriteMessageIds = true
  const p = person(), w = await start([mail(1)], [p])
  ann.trouble(/POST \/upload/, 'act then drop'); ann.trouble(/GET \/gmail\/(messages|profile)/, { status: 500 }, 1000)
  await run(at(2027, 7, 5, 9, 20))
  expect(to(p)).toEqual(['Subject 1'])
  // Paused for ten days. Meanwhile the owner writes from there by hand.
  pauseWorkflow(w.id); ann.calm()
  for (let i = 0; i < 40; i++) ann.write(ann.email, 'By hand', { to: `someone${i}@example.com`, labels: ['SENT'], at: at(2027, 7, 6, 10, i) })
  vi.setSystemTime(at(2027, 7, 15, 9)); publish(w.id)
  await run(at(2027, 7, 15, 11))
  ann.rewriteMessageIds = false
  expect([to(p), leadOf(w.id, p.id).status]).toEqual([['Subject 1'], 'done'])
})

const LATE = 'goes out by itself'
/** Whoever gets the tag is in it right away, no list and no turns. */
function onTag(steps: WorkflowStep[], settings: SettingsPatch = {}) {
  const tag = resolveTag(`tag ${++n}`).id, w = createWorkflow({ name: `Tagged ${n}`, graph: { triggers: [{ id: 't1', type: 'tag_added', config: { tagIds: [tag] } }], steps }, settings: { stopOnResponse: true, ...settings } })
  publish(w.id)
  return { w, join: async (p: { id: string }) => { addTag(p.id, tag); await tick() } }
}
it('holds back an email that waited for Google when it should not go out any more', async () => {
  vi.setSystemTime(at(2027, 8, 2, 9))
  if (!listMailboxes()[0].connected) await fake.signIn(app, { account: listMailboxes()[0].id }, ann)
  const { w, join } = onTag([mail(1), wait(1, 'hours'), mail(2, { thread: 'reply' }), { ...wait(5), id: 'wait_2' }, mail(3)], { window: { start: '08:00', end: '18:00', days: [] } }), [quiet, answers, blocked, stopped, away] = [person(), person(), person(), person(), person()], all = [quiet, answers, blocked, stopped, away]
  for (const p of all) await join(p)
  expect(all.map(to)).toEqual(all.map(() => ['Subject 1']))
  // The internet is gone when the second one is due.
  await run(at(2027, 8, 2, 9, 50)); pointAtFakeGoogle('http://127.0.0.1:59871', NEAR); await run(at(2027, 8, 2, 10, 10))
  expect(db.select().from(messages).where(eq(messages.status, 'failed')).all().filter(m => m.error?.includes(LATE))).toHaveLength(5)
  const [first] = ann.sent().filter(m => ann.header(m.id, 'To') === answers.email), answer = (p: { email: string | null }, body: string, headers = '') => ann.write(p.email!, body, { subject: 'Re: Subject 1', threadId: first.threadId, headers: `In-Reply-To: ${ann.header(ann.sent().find(m => ann.header(m.id, 'To') === p.email)!.id, 'Message-ID')}${headers}`, at: Date.now() })
  answer(answers, 'Yes please'); answer(away, 'I am on holiday', '\nAuto-Submitted: auto-replied')
  block([blocked.email!]); updatePeople(w.id, { ids: [leadOf(w.id, stopped.id).id], action: 'stop' })
  // Back online in the middle of the night, then in the morning.
  const look = () => inAccount(listMailboxes()[0].id, checkGoogle)
  vi.setSystemTime(at(2027, 8, 3, 3)); pointAtFakeGoogle(fake.url, NEAR); await look(); await tick()
  expect(all.map(p => to(p).length)).toEqual([1, 1, 1, 1, 1])
  vi.setSystemTime(at(2027, 8, 3, 9)); await look(); await tick()
  expect(all.map(p => to(p).length)).toEqual([2, 1, 1, 1, 2])
  // The rest says why, and never leaves by itself any more.
  vi.setSystemTime(at(2027, 8, 3, 12)); await look(); await tick()
  expect(all.map(p => to(p).length)).toEqual([2, 1, 1, 1, 2])
  expect(db.select().from(messages).where(eq(messages.status, 'failed')).all().filter(m => all.some(p => p.id === m.contactId)).map(m => m.error).sort()).toEqual([expect.stringContaining('The automation'), expect.stringContaining('never-email list'), expect.stringContaining('They replied')].sort((a, b) => String(a).localeCompare(String(b))))
})
it('reads what came in overnight before anyone hears from it, also when the first look after waking up finds no internet', async () => {
  vi.setSystemTime(at(2027, 8, 9, 9)); const id = listMailboxes()[0].id, look = () => inAccount(id, checkGoogle)
  const { join } = onTag([mail(1), wait(1), mail(2, { thread: 'reply' })]), [answers, quiet] = [person(), person()]
  await look(); await join(answers); await join(quiet)
  expect([to(answers), to(quiet)]).toEqual([['Subject 1'], ['Subject 1']])
  const first = ann.sent().find(m => ann.header(m.id, 'To') === answers.email)!
  ann.write(answers.email!, 'Yes, call me', { subject: 'Re: Subject 1', threadId: first.threadId, headers: `In-Reply-To: ${ann.header(first.id, 'Message-ID')}`, at: at(2027, 8, 9, 22) })
  // Opened again in the morning. The network needs a moment, and the next look is some minutes away.
  vi.setSystemTime(at(2027, 8, 10, 9, 30)); pointAtFakeGoogle('http://127.0.0.1:59871', NEAR); await tick(); await look(); pointAtFakeGoogle(fake.url, NEAR)
  for (let i = 1; i < 60; i++) await go(at(2027, 8, 10, 9, 30) + i * 3_000)
  expect([to(answers).length, to(quiet).length]).toEqual([1, 1])
  await look(); for (let i = 0; i < 3; i++) await go(Date.now() + 3_000)
  expect([to(answers), to(quiet)]).toEqual([['Subject 1'], ['Subject 1', 'Re: Subject 1']])
  // Nobody waits forever for a mailbox that cannot be read.
  const late = person(); await join(late); vi.setSystemTime(at(2027, 8, 11, 9, 30)); ann.trouble(/GET \/gmail\/(history|profile)/, googleError(429, 'rateLimitExceeded'), 1000); await look()
  await run(at(2027, 8, 11, 9, 45)); expect(to(late)).toHaveLength(2)
})
it('stops for an answer to an email that was only found to have gone out', async () => {
  vi.setSystemTime(at(2027, 8, 16, 9)); ann.calm(); const id = listMailboxes()[0].id, look = () => inAccount(id, checkGoogle)
  const p = person(), w = await start([mail(1), wait(2, 'hours'), { id: 'call', type: 'create_task', config: { title: 'Call {{contact.first_name}} about "{{steps.mail_1.subject}}"', type: 'call' } }, { ...wait(1), id: 'wait_9' }, mail(2)], [p])
  // One that is still running from before does not count.
  await tick(); await look(); await look()
  // Gmail takes it and nobody hears. The next look at the mailbox finds it in Sent.
  ann.trouble(/POST \/upload/, 'act then drop'); ann.trouble(/GET \/gmail\/messages/, { status: 500 }, 1000)
  await run(at(2027, 8, 16, 9, 6)); expect([to(p), leadOf(w.id, p.id).emails]).toEqual([['Subject 1'], 0])
  ann.calm(); await look(); await run(at(2027, 8, 16, 9, 30))
  expect(leadOf(w.id, p.id)).toMatchObject({ status: 'active', stepId: 'wait_2hours', emails: 1 })
  const [first] = ann.sent().filter(m => ann.header(m.id, 'To') === p.email)
  ann.write(p.email!, 'Not now please', { subject: 'Re: Subject 1', threadId: first.threadId, headers: `In-Reply-To: ${ann.header(first.id, 'Message-ID')}`, at: Date.now() })
  await look(); await tick()
  expect(leadOf(w.id, p.id).status).toBe('replied')
})
it('hears answers to every automation in a mailbox that is not synced otherwise', async () => {
  vi.setSystemTime(at(2027, 12, 6, 9)); const { id } = listMailboxes()[0], look = () => inAccount(id, checkGoogle)
  updateMailbox(id, { syncMail: false }); await look(); await look()
  // Nothing went to a list from here for months.
  const { w, join } = onTag([mail(1), wait(1), mail(2)]), p = person(); await join(p)
  const [first] = ann.sent().filter(m => ann.header(m.id, 'To') === p.email)
  ann.write(p.email!, 'Yes please', { subject: 'Re: Subject 1', threadId: first.threadId, headers: `In-Reply-To: ${ann.header(first.id, 'Message-ID')}`, at: Date.now() }); await go(at(2027, 12, 6, 9, 1)); await look(); await tick()
  updateMailbox(id, { syncMail: true })
  expect(leadOf(w.id, p.id).status).toBe('replied')
})
