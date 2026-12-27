import fs from 'node:fs'
import { sql } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { SettingsPatch, WorkflowBranch, WorkflowStep } from '../shared/types.ts'
import { db, mailboxes, syncState } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { mergeContacts, eraseContacts } from '../server/services/contacts.ts'
import { noteEvent } from '../server/services/email-log.ts'
import { filePath, saveFile } from '../server/services/files.ts'
import { deliverDue, sendMessage } from '../server/services/messages.ts'
import { block, blockedAs } from '../server/services/never-email.ts'
import { addTag, resolveTag } from '../server/services/tags.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople } from '../server/workflows/people.ts'
import { getRun } from '../server/workflows/runs.ts'
import { tick as senderTick } from '../server/workflows/sender.ts'
import { createWorkflow, pauseWorkflow, publish } from '../server/workflows/store.ts'
import { at, box, clean, fakeProvider, flow, goTo, leadOf, MIN, person, reply, run, runDays, tick, world, ZONE } from './campaign-world.ts'

/** What must never happen, tried from many sides: twice, after an answer, after an unsubscribe, outside the hours, above a limit. */
vi.mock('../server/providers/google-sync.ts', async original => ({ ...await original<object>(), refreshMailbox: (id: string) => world.refresh(id), accountHealth: (id: string) => ({ connected: !world.offline.has(id), lastSyncAt: null, problem: null }) }))
vi.mock('../server/providers/index.ts', async original => {
  const real = await original<typeof import('../server/providers/index.ts')>()
  return { ...real, emailProvider: (c: { sample: boolean }, id?: string | null) => (c.sample || !db.select().from(mailboxes).all().length ? real.emailProvider(c as { sample: boolean }) : fakeProvider(id ?? 'main')), providerFor: (m: any, c: any) => (c.sample || m.provider === 'practice' || m.channel === 'sms' ? real.providerFor(m, c) : fakeProvider(m.mailboxId ?? 'main')) }
})
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async (domain: string) => !world.noMail.has(domain) }))

const START = at(2027, 6, 7, 8), NINE = at(2027, 6, 7, 9)
beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer) })
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(START); setAccount({ timezone: ZONE, ownerName: 'Sam Reed' }); setSetting('practice_mode', true); clean() })
afterEach(async () => { await settled(); vi.useRealTimers() })
const settled = async () => { await workflowsSettled(); await eventsSettled() }
const mail = (n: number, config: Record<string, unknown> = {}): WorkflowStep => ({ id: `mail_${n}`, type: 'send_email', config: { subject: `Subject ${n}`, html: `<p>Email ${n} for {{firstName}}</p>`, thread: 'new', ...config } })
const pause = (amount: number, unit = 'days', n = 1): WorkflowStep => ({ id: `wait_${n}`, type: 'wait', config: { mode: 'duration', duration: { amount, unit } } })
async function on(steps: WorkflowStep[], people: { id: string }[], settings: SettingsPatch = {}) { const w = flow(steps, settings); if (people.length) expect((await addPeople(w.id, { contactIds: people.map(p => p.id) })).added).toBe(people.length); return publish(w.id) }
const got = (c: { email: string | null }) => world.sent.filter(s => s.to === c.email).map(s => s.body.slice(0, 7))

it('writes nothing more to someone who had it all already, when two contacts turn out to be the same person', async () => {
  box('a', { gapMin: 1 })
  const old = person(), w = await on([mail(1), pause(1), mail(2)], [old]); await runDays(3, 10 * MIN)
  expect(got(old)).toEqual(['Email 1', 'Email 2'])
  vi.setSystemTime(at(2027, 6, 14, 8, 30))
  const again = person(); await addPeople(w.id, { contactIds: [again.id] })
  await goTo(at(2027, 6, 14, 9)); expect(leadOf(w.id, again.id).where).toBe('In line for Email 1')
  mergeContacts(old.id, again.id); await settled()
  await runDays(3, 10 * MIN)
  expect(world.sent.map(s => s.body.slice(0, 7))).toEqual(['Email 1', 'Email 2'])
  expect(leadOf(w.id, old.id)).toMatchObject({ status: 'done', emails: 2 })
  // The same the other way round, and someone who answered stays out.
  const [answered, fresh] = [person(), person()], w2 = await on([mail(1), pause(1), mail(2)], [answered]); vi.setSystemTime(at(2027, 6, 21, 8, 55)); await run(at(2027, 6, 21, 10), MIN)
  await reply(world.sent.at(-1)!, 'Let us talk in autumn'); await runDays(1, 10 * MIN); world.sent = []
  await addPeople(w2.id, { contactIds: [fresh.id] }); vi.setSystemTime(at(2027, 6, 23, 8, 30)); await tick(); await goTo(at(2027, 6, 23, 9)); expect(leadOf(w2.id, fresh.id).where).toBe('In line for Email 1')
  mergeContacts(fresh.id, answered.id); await runDays(3, 10 * MIN)
  expect([world.sent, leadOf(w2.id, fresh.id).status]).toEqual([[], 'replied'])
})

it('never writes to an address again that unsubscribed, also when the CRM closes that very moment or the contact is gone', async () => {
  box('a', { gapMin: 1 })
  const [now, gone, late] = [person(), person(), person()], first = await on([mail(1), pause(1), mail(2)], [now, gone, late]); await run(at(2027, 6, 7, 10), MIN)
  const sent = (c: { id: string }) => world.sent.find(s => s.contactId === c.id)!.id
  // Nothing that comes after this is done any more when the CRM closes right here.
  noteEvent(sent(now), { type: 'unsubscribe' })
  expect(blockedAs(now.email!)).toBe('unsubscribed')
  // The owner clears out the list, and then someone on it clicks the link in the email.
  const id = sent(gone); eraseContacts([gone.id, late.id]); await settled()
  expect(blockedAs(gone.email!)).toBeNull()
  noteEvent(id, { type: 'unsubscribe' }); await settled()
  expect([blockedAs(gone.email!), blockedAs(late.email!)]).toEqual(['unsubscribed', null])
  // The same people come in again with the next file.
  const next = flow([mail(3)]), rows = [now, gone, late].map(c => ({ email: c.email!, firstName: 'Again' }))
  expect((await addPeople(next.id, { rows, source: 'next.csv' })).skipped).toEqual([{ reason: 'Asked not to get emails', count: 1 }, { reason: 'Unsubscribed before', count: 1 }])
  expect(first.id).not.toBe(next.id)
})

/** Whoever gets the tag is in it right away, no list and no turns. */
function onTag(steps: WorkflowStep[], settings: SettingsPatch = {}) {
  const { id } = resolveTag(`tag ${Math.random()}`), w = createWorkflow({ name: 'Tagged', graph: { triggers: [{ id: 't1', type: 'tag_added', config: { tagIds: [id] } }], steps }, settings: { stopOnResponse: true, ...settings } })
  publish(w.id)
  return { w, join: (p: { id: string }) => addTag(p.id, id) }
}
it('looks at the hours, the pause and the limit again when a slow email in front of it took its time', async () => {
  for (const what of ['the hours end', 'it is paused', 'the mailbox is full'] as const) {
    clean(); vi.setSystemTime(START); box('a', { gapMin: 1, gapExtra: 0, dailyLimit: 3 })
    const p = person(), list = await on([mail(1)], [p], { sending: { windows: [{ days: ['mon'], start: '09:00', end: '17:00' }] } }); await goTo(at(2027, 6, 7, 16, 50))
    // Three welcome emails are on their way, and there is only room for three at a time.
    let go = () => {}; const gone = new Promise<void>(r => { go = r }); world.slow = m => (m.subject === 'Welcome' ? gone : undefined)
    const { join } = onTag([mail(9, { subject: 'Welcome' })], { email: { mailboxes: ['a'] } }); for (let i = 0; i < 3; i++) join(person())
    await new Promise(r => setTimeout(r, 30)); vi.setSystemTime(at(2027, 6, 7, 16, 56)); const looking = senderTick(); await new Promise(r => setTimeout(r, 30))
    expect([what, leadOf(list.id, p.id).nextAt, getRun(leadOf(list.id, p.id).runId!)!.status]).toEqual([what, null, 'active'])
    if (what === 'the hours end') vi.setSystemTime(at(2027, 6, 7, 17, 20))
    if (what === 'it is paused') pauseWorkflow(list.id)
    go(); await looking; await settled()
    expect([what, got(p)]).toEqual([what, []])
    world.slow = null; if (what === 'it is paused') publish(list.id)
    await run(at(2027, 6, 7, 18), MIN); expect([what, got(p).length]).toEqual([what, 0])
    vi.setSystemTime(at(2027, 6, 14, 8, 55)); await run(at(2027, 6, 14, 10), MIN)
    expect([what, got(p)]).toEqual([what, ['Email 1']])
  }
})
it('does not put its first email into a thread the owner had with them about something else', async () => {
  box('a', { gapMin: 1 }); box('b', { gapMin: 1 })
  const [invoiced, wrote] = [person(), person()]
  for (const c of [invoiced, wrote]) await sendMessage({ contactId: c.id, channel: 'email', subject: 'Invoice 123', body: 'Here it is', mailboxId: 'b' })
  vi.setSystemTime(START + MIN); await reply({ contactId: wrote.id, to: wrote.email!, mailbox: 'b', threadId: world.sent[1].threadId ?? `t-${world.sent[1].id}`, id: world.sent[1].id }, 'Do you also do roofs?', { subject: 'Roofs' })
  await sendMessage({ contactId: wrote.id, channel: 'email', subject: 'Re: Roofs', body: 'We do', mailboxId: 'b' }); world.sent = []
  // It starts when someone writes, and answers that. These two are put in by hand.
  const w = flow([mail(1, { thread: 'reply', subject: '' })], { sending: { includeBusy: true } }, [{ id: 't', type: 'customer_replied', config: { channel: 'email' } }]); publish(w.id)
  await addPeople(w.id, { contactIds: [invoiced.id, wrote.id] }); await goTo(NINE); await run(at(2027, 6, 7, 11), MIN)
  expect(world.sent.map(s => [s.to, s.subject])).toEqual([[wrote.email, 'Re: Roofs']])
})
it('goes on after the clock of the computer was wrong for a while', async () => {
  box('a', { gapMin: 1 })
  vi.setSystemTime(at(2028, 6, 6, 9)); const early = person(); await on([mail(1)], [early], { sending: { windows: [{ days: ['mon', 'tue'], start: '08:00', end: '18:00' }] } }); await run(at(2028, 6, 6, 9, 5), MIN)
  expect(got(early)).toEqual(['Email 1'])
  // Right again, a year earlier. That mailbox does not rest until then.
  vi.setSystemTime(NINE); const p = person(); await on([mail(1)], [p]); await run(at(2027, 6, 7, 10), MIN)
  expect(got(p)).toEqual(['Email 1'])
})
it('goes on with everyone else while some wait for tomorrow, because two at their company got one today', async () => {
  for (const id of ['a', 'b', 'c']) box(id, { gapMin: 1, gapExtra: 0, dailyLimit: 100 })
  const people = Array.from({ length: 90 }, (_, i) => person({ email: `someone${i}@firm${Math.floor(i / 3)}.example` })), w = await on([mail(1)], people)
  await run(at(2027, 6, 7, 16), 30_000)
  expect(world.sent).toHaveLength(60)
  vi.setSystemTime(at(2027, 6, 8, 8, 55)); await run(at(2027, 6, 8, 12), MIN)
  expect([world.sent.length, new Set(world.sent.map(s => s.to)).size, leadOf(w.id, people[89].id).status]).toEqual([90, 90, 'done'])
})
it('keeps to the never-email list in email steps from before there was a choice of thread', async () => {
  box('a', { gapMin: 1 })
  const old = (n: number): WorkflowStep => ({ id: `old_${n}`, type: 'send_email', config: { subject: `Old ${n}`, html: `<p>Old one ${n}</p>` } }), { join } = onTag([old(1), pause(1, 'hours'), old(2)]), [fine, listed, later] = [person(), person(), person()]
  block([listed.email!.split('@')[1]])
  for (const p of [fine, listed, later]) join(p)
  await tick(); block([later.email!]); await run(at(2027, 6, 7, 10), MIN)
  expect([fine, listed, later].map(p => got(p).length)).toEqual([2, 0, 1])
})
it('sends nothing from a mailbox that is switched off, also when the automation has none picked', async () => {
  box('main', { gapMin: 1, paused: true })
  const old: WorkflowStep = { id: 'old_1', type: 'send_email', config: { subject: 'Old', html: '<p>Old one</p>' } }, a = onTag([mail(1)]), b = onTag([old]), [p, q] = [person(), person()]
  // One answers what they wrote, and that goes out from where they wrote to.
  const answer = createWorkflow({ name: 'Answers', graph: { triggers: [{ id: 't', type: 'customer_replied', config: { channel: 'email' } }], steps: [mail(1, { thread: 'reply' })] } }), wrote = person(); publish(answer.id)
  a.join(p); b.join(q); await reply({ contactId: wrote.id, to: wrote.email!, mailbox: 'main', threadId: 't1' }, 'Are you there?', { subject: 'Question' }); await tick(); await run(at(2027, 6, 7, 10), MIN)
  expect([leadOf(a.w.id, p.id), leadOf(b.w.id, q.id), leadOf(answer.id, wrote.id)].map(x => x.where.includes('which is paused')).concat(world.sent.length > 0)).toEqual([true, true, true, false])
  db.update(mailboxes).set({ paused: false }).run(); await run(at(2027, 6, 7, 11), MIN)
  expect([got(p), got(q), got(wrote)]).toEqual([['Email 1'], ['Old one'], ['Email 1']])
})
it('loses nobody because of a Cc that was mistyped, and says so before it is turned on', async () => {
  box('a', { gapMin: 1 })
  const people = [person(), person()], w = await on([mail(1, { cc: 'sam@acme.example' }), pause(1), mail(2)], people)
  // Changed later on, past the check.
  db.run(sql`update workflow_versions set graph = replace(graph, 'sam@acme.example', 'sam@, boss@acme.example') where workflow_id = ${w.id}`)
  await run(at(2027, 6, 7, 10), MIN)
  expect(people.map(p => [leadOf(w.id, p.id).status, got(p)])).toEqual(people.map(() => ['active', ['Email 1']])); expect(world.sent[0].cc).toBe('boss@acme.example')
  expect(checkWorkflow(flow([mail(1, { cc: 'sam@, {{contact.email}}' })]).id).problems.map(x => x.message)).toContain('Email 1: "sam@" in Cc is not an email address')
})
it('waits for an attachment that is still on its way from another computer, instead of letting everything go at once later', async () => {
  box('a', { gapMin: 5, gapExtra: 0, dailyLimit: 5 })
  const file = saveFile({ name: 'Prices.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4') }), there = filePath(file), away = `${there}.away`
  const people = Array.from({ length: 12 }, () => person()); await on([mail(1, { fileIds: [file.id] }), pause(1), mail(2, { thread: 'reply' })], people)
  fs.renameSync(there, away); db.insert(syncState).values({ key: 'link', value: {} }).run()
  await run(at(2027, 6, 7, 11), MIN); await deliverDue()
  expect(world.sent).toEqual([])
  fs.renameSync(away, there)
  await run(at(2027, 6, 7, 11, 20), MIN); await deliverDue()
  expect(world.sent.length).toBeLessThanOrEqual(5); expect(world.sent.every((s, i) => !i || s.at - world.sent[i - 1].at >= 5 * MIN)).toBe(true)
  await run(at(2027, 6, 7, 16), MIN); await deliverDue(); db.delete(syncState).run()
  expect([world.sent.length, new Set(world.sent.map(s => s.to)).size]).toEqual([5, 5])
})
