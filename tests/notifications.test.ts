import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { db, notifications } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { setSetting } from '../server/lib/settings.ts'
import { markSeen, notify, takeBack } from '../server/services/activity.ts'
import { fromEmails } from '../shared/workflows.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople } from '../server/workflows/people.ts'
import { createWorkflow, pauseWorkflow, publish } from '../server/workflows/store.ts'
import { createContact, eraseContacts, mergeContacts } from '../server/services/contacts.ts'
import { listAnswers, makeForm, takeForm } from '../server/services/forms.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { practiceReply, receiveMessage, sendMessage } from '../server/services/messages.ts'

const MIN = 60_000
let now = Date.parse('2027-03-01T15:00:00Z')
beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer) })
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: now += 60 * MIN }); db.delete(notifications).run(); setSetting('practice_mode', true) })
afterEach(async () => { await eventsSettled(); vi.useRealTimers() })

const bell = () => db.select().from(notifications).all().toSorted((a, b) => b.createdAt - a.createdAt).map(n => [n.title, n.link])
const wrote = (who: string, body = 'Hello') => notify(`${who} emailed you`, { body, link: `/c/${who}`, group: 'messages', who })
let n = 0
const person = (name: string) => createContact({ name, email: `n${++n}@client.test`, type: 'cold' })

it('keeps a few apart, each with its own link, and makes one line out of many', () => {
  for (const who of ['Ann', 'Ben', 'Cid']) wrote(who)
  expect(bell()).toHaveLength(3)
  wrote('Dee')
  expect(bell()).toEqual([['4 people wrote to you', '/conversations?view=unread']])
  wrote('Eve'); wrote('Ann', 'Again')
  expect(bell()).toEqual([['5 people wrote to you', '/conversations?view=unread']])
  expect(db.select().from(notifications).all()[0].body).toBe('Ann, Ben, Cid and 2 more')
  // Another kind is another line.
  notify('Fay booked Intro call', { link: '/calendar?appointment=1', group: 'bookings', who: 'Fay' })
  expect(bell()).toHaveLength(2)
})
it('says it once when the same person writes again, and starts anew once it was read or is old', () => {
  wrote('Ann', 'One'); vi.setSystemTime(Date.now() + MIN); wrote('Ann', 'Two')
  expect(db.select().from(notifications).all().map(x => x.body)).toEqual(['Two'])
  markSeen('/c/Ann'); wrote('Ann', 'Three')
  expect(bell()).toHaveLength(2)
  for (const who of ['Ben', 'Cid', 'Dee']) wrote(who)
  expect(db.select().from(notifications).all().filter(x => !x.readAt).map(x => x.title)).toEqual(['4 people wrote to you'])
  vi.setSystemTime(Date.now() + 11 * MIN); wrote('Eve')
  expect(bell()[0]).toEqual(['Eve emailed you', '/c/Eve'])
})
it('names each mailbox that needs a sign-in, until there are many', () => {
  const lost = (who: string) => notify(`${who} needs you to sign in again`, { link: '/workflows?tab=mailboxes', group: 'sign_in', who })
  lost('a@work.test'); lost('b@work.test')
  expect(bell().map(b => b[0]).sort()).toEqual(['a@work.test needs you to sign in again', 'b@work.test needs you to sign in again'])
  lost('c@work.test'); lost('d@work.test')
  expect(bell()).toEqual([['4 accounts need you to sign in again', '/workflows?tab=mailboxes']])
})
it('gives way to better news about the same message', () => {
  for (const who of ['Ann', 'Ben']) wrote(who)
  expect(takeBack('messages', '/c/Ann')).toEqual({ body: 'Hello' })
  expect(bell()).toEqual([['Ben emailed you', '/c/Ben']])
  for (const who of ['Cid', 'Dee', 'Eve']) wrote(who)
  expect(takeBack('messages', '/c/Dee')).toEqual({ body: null })
  expect(bell()[0][0]).toBe('3 people wrote to you')
  expect(takeBack('messages', '/c/Nobody')).toBeNull()
})
it('tells about answers to an email campaign, a pause and nothing twice', async () => {
  const people = ['Ann Low', 'Ben Fox', 'Cid Ray'].map(person), w = createWorkflow({ name: 'Clinics', list: true, graph: { triggers: [], steps: fromEmails([{ id: 's', waitDays: 0, wordings: [{ subject: 'Hi', html: '<p>Hello</p>' }] }]) }, settings: { sending: { stopForCompany: false } } })
  await addPeople(w.id, { contactIds: people.map(p => p.id) })
  publish(w.id, { practice: true })
  for (const p of people) await sendMessage({ contactId: p.id, channel: 'email', subject: 'Hi', body: 'Hello', practice: true, origin: { workflowId: w.id, stepId: 's', variantId: 'a' } })
  await eventsSettled(); db.delete(notifications).run()
  await practiceReply({ contactId: people[0].id, channel: 'email', body: 'Sounds good, tell me more' }); await eventsSettled()
  await practiceReply({ contactId: people[1].id, channel: 'email', body: 'No thanks' }); await eventsSettled()
  const titles = bell().map(b => b[0])
  expect(titles.toSorted()).toEqual(['Ann Low is interested', 'Ben Fox emailed you'])
  expect(bell().every(([, link]) => link!.startsWith('/conversations/'))).toBe(true)
  db.delete(notifications).run()
  pauseWorkflow(w.id, 'Email 1 has no subject'); pauseWorkflow(w.id, 'Email 1 has no subject')
  expect(db.select().from(notifications).all()).toMatchObject([{ title: '"Clinics" was paused', body: 'Email 1 has no subject.', link: `/workflows/${w.id}` }])
  // What the owner does is no news to them.
  publish(w.id); db.delete(notifications).run(); pauseWorkflow(w.id)
  expect(bell()).toEqual([])
})
it('survives a night of answers', async () => {
  const people = Array.from({ length: 12 }, (_, i) => person(`P${i} Night`))
  for (const p of people) receiveMessage({ channel: 'email', from: p.email!, body: 'Hi', provider: 'gmail', providerId: `night-${p.id}` })
  await eventsSettled()
  expect(bell()).toEqual([['12 people wrote to you', '/conversations?view=unread']])
  const list = await (await app.request('http://localhost:4747/api/notifications', { headers: { host: 'localhost:4747' } }, { door: 'home' })).json() as unknown[]
  expect(list).toHaveLength(1)
})

const answer = async (formId: string, end: string, answers: Record<string, string>) => { const id = crypto.randomUUID(); await takeForm({ id, formId, answers, files: [], score: null, end, agreed: null, timezone: '', visit: null }, Date.now()); return id }
it('makes one line out of a hundred answers to a form', async () => {
  const { id, content } = makeForm({ kind: 'form', template: 'contact' }), send = (i: number) => answer(id, content.ends[0].id, { first_name: `Q${i}`, last_name: 'Form', email: `q${i}@client.test` })
  for (let i = 0; i < 3; i++) await send(i)
  expect(bell()).toHaveLength(3)
  for (let i = 3; i < 100; i++) await send(i)
  expect(bell()).toEqual([['100 answers to your forms', '/forms']])
})
it('takes the news of an answer away with whoever sent it, and their answers when they are deleted for good', async () => {
  const { id, content } = makeForm({ kind: 'form', template: 'contact' }), send = async (name: string) => { await answer(id, content.ends[0].id, { first_name: name, email: `${name}@form.test` }); return listAnswers(id).rows.find(r => r.contactName === name)!.contactId! }
  const [ann, ben, cid] = [await send('Ann'), await send('Ben'), await send('Cid')]
  mergeContacts(ann, ben)
  expect(listAnswers(id).rows.map(r => r.contactId).sort()).toEqual([ann, ann, cid].sort())
  deleteContacts([ann])
  expect(bell().map(([title]) => title)).toEqual([expect.stringContaining('Cid')])
  eraseContacts([ann])
  expect(listAnswers(id).rows.map(r => r.contactId)).toEqual([cid])
})

it('keeps what kind of news it is for somebody alone too, so they can choose what their computer shows', () => {
  wrote('Ann'); notify('Ann is waiting', { kind: 'question' }); notify('A mailbox paused itself')
  expect(db.select().from(notifications).all().map(n => [n.title, n.kind])).toEqual(expect.arrayContaining([['Ann is waiting', 'question'], ['A mailbox paused itself', 'trouble']]))
})
