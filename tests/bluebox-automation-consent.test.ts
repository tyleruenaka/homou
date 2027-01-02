import { eq } from 'drizzle-orm'
import { JSDOM } from 'jsdom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { forms as cloudForms, FORM_TABLES } from '../cloud/forms.ts'
import { newTicket, sealOf, TABLES as BOOKING_TABLES } from '../cloud/booking.ts'
import { TABLES, type Env } from '../cloud/store.ts'
import { formHtml } from '../shared/form-kit/render.ts'
import type { FormContent, FormEvent } from '../shared/forms.ts'
import { newStep } from '../shared/workflows.ts'
import { app } from '../server/app.ts'
import { activities, calls, contacts, customFields, db, messages, notes, tasks, workflowLogs, workflowRuns, workflows } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import type { Door } from '../server/lib/door.ts'
import { removeSetting, setAccount, setSetting } from '../server/lib/settings.ts'
import { lookAfterBluebox } from '../server/providers/bluebox-calls.ts'
import { LONGEST_BLUEBOX_CONTEXT } from '../server/providers/bluebox-context.ts'
import { aiCallConsentFor, aiCallConsentOf, aiCallHeldBack, noteAiCallConsent } from '../server/services/consent.ts'
import { createContact, getContact, listContacts, mergeContacts, updateContact } from '../server/services/contacts.ts'
import { importContacts } from '../server/services/contact-bulk.ts'
import { createField } from '../server/services/fields.ts'
import { draftDoc, listAnswers, makeForm, takeForm } from '../server/services/forms.ts'
import { receiveMessage } from '../server/services/messages.ts'
import { createNote } from '../server/services/tasks.ts'
import { startWidget } from '../server/services/widget.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { recoverRuns, tick, workflowsSettled } from '../server/workflows/engine.ts'
import { writableFields } from '../server/workflows/fields.ts'
import { createWorkflow, publish } from '../server/workflows/store.ts'
import { fakeD1 } from './cloud-fake.ts'
import { enroll } from './enroll.ts'
import { startFakeBluebox } from './fake-bluebox.ts'

let bluebox: Awaited<ReturnType<typeof startFakeBluebox>>, n = 0
const phone = () => `+1415555${String(3000 + ++n)}`
const person = (more: Parameters<typeof createContact>[0] = {}) => createContact({ firstName: 'Maya', lastName: `Lead${++n}`, phone: phone(), ...more })
async function req<T = any>(method: string, to: string, body?: unknown, door: Door = 'home') {
  const res = await app.request(`http://localhost:4747/api${to}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door })
  return { status: res.status, body: await res.json() as T }
}
const connect = async (mode: 'Rehearsal' | 'MacContinuity' = 'MacContinuity') => {
  expect((await req('POST', '/phone/bluebox/connect', { url: bluebox.url })).status).toBe(200)
  if (mode !== 'Rehearsal') expect((await req('PATCH', '/phone/bluebox', { mode })).status).toBe(200)
}
const atNoon = () => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T18:00:00Z').getTime() })

beforeAll(() => {
  seed()
  startWidget()
  setAccount({ businessName: 'Acme LLC', ownerEmail: 'owner@acme.test', timezone: 'UTC' })
})
beforeEach(async () => {
  bluebox = await startFakeBluebox()
  for (const key of ['bluebox', 'bluebox_calls', 'phone', 'practice_mode']) removeSetting(key)
  db.delete(workflowRuns).run(); db.delete(workflows).run(); db.delete(tasks).run(); db.delete(notes).run(); db.delete(customFields).run(); db.delete(contacts).run()
  await eventsSettled()
})
afterEach(async () => { vi.useRealTimers(); await bluebox.stop() })
afterAll(() => { removeSetting('bluebox') })

describe('AI call consent', () => {
  it('records when and how a lead agreed on their page, mirrors for filters, and blocks plain contact edits from fabricating consent', async () => {
    const maya = person({ custom: { ai_call_consent: 'yes' } })
    expect(maya.custom.ai_call_consent).toBeUndefined()
    expect(aiCallConsentOf(maya.id)).toBeNull()

    const edited = updateContact(maya.id, { firstName: 'Maya2', custom: { ai_call_consent: 'yes' } })
    expect(edited.custom.ai_call_consent).toBeUndefined()
    expect(aiCallConsentOf(maya.id)).toBeNull()

    const imported = importContacts({ rows: [{ firstName: 'Ben', lastName: 'Import', phone: phone(), custom: { ai_call_consent: 'yes' } }] })
    expect(getContact(imported.added[0]).custom.ai_call_consent).toBeUndefined()
    expect(writableFields().has('contact.ai_call_consent')).toBe(false)

    expect((await req('POST', `/widget/ai-call-consent/${maya.id}`, { how: 'no' })).status).toBe(400)
    const saved = await req('POST', `/widget/ai-call-consent/${maya.id}`, { how: 'Agreed during intake call' })
    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({ state: 'yes', how: 'you', note: 'Agreed during intake call', phone: maya.phone })
    expect(getContact(maya.id).custom.ai_call_consent).toBe('yes')
    expect((await req('GET', `/widget/ai-call-consent/${maya.id}`)).body).toMatchObject({ state: 'yes', note: 'Agreed during intake call' })

    const updatedAfterConsent = updateContact(maya.id, { jobTitle: 'Founder', custom: { ai_call_consent: 'none' } })
    expect(updatedAfterConsent.custom.ai_call_consent).toBe('yes')

    const found = listContacts({ filters: { match: 'all', conditions: [{ field: 'contact.ai_call_consent', op: 'includes_any', value: ['yes'] }] } })
    expect(found.ids).toEqual([maya.id])

    const twin = person()
    expect(mergeContacts(twin.id, maya.id).custom.ai_call_consent).toBe('yes')
    expect(aiCallConsentFor(twin.id, maya.phone!)?.state).toBe('yes')

    const noPhone = createContact({ firstName: 'Pat', email: `pat${++n}@acme.test` })
    expect((await req('POST', `/widget/ai-call-consent/${noPhone.id}`, { how: 'Agreed in person' })).status).toBe(400)
  })

  it('asks for AI calls on a form that is set to it, and records form consent with proof', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T15:00:00Z') })
    await connect('MacContinuity')
    const plain: FormContent = {
      steps: [{ id: 's1', fields: [{ id: 'name', type: 'name', label: 'Name', required: true }, { id: 'phone', type: 'phone', label: 'Phone' }] }],
      one: false, button: 'Send', ends: [{ id: 'end', title: 'Thanks', text: 'Done' }],
      look: { color: '#2563eb', corners: 'soft', theme: 'light', labels: 'above' }, progress: false, showScore: false,
    }
    const links = { privacy: 'https://acme.test/privacy', terms: 'https://acme.test/terms' }, asking = (more: object): FormContent => ({ ...plain, steps: [{ ...plain.steps[0], fields: [...plain.steps[0].fields, { id: 'texts', type: 'consent', label: 'Text messages', ...more }] }] })
    for (const content of [plain, asking({}), asking({ aiCalls: false })]) expect(draftDoc(makeForm({ kind: 'form', name: 'Plain form', content }).id, links)!.texts?.aiCalls).toBeUndefined()
    const form = makeForm({ kind: 'form', name: 'Lead form', content: asking({ aiCalls: true }) })
    const doc = draftDoc(form.id, links)!
    expect(doc.texts?.aiCalls).toContain('automated AI voice calls from Acme LLC')

    const html = formHtml(doc, { api: 'https://acme.test', mode: 'page' })
    const { document } = new JSDOM(html).window
    const boxes = [...document.querySelectorAll<HTMLInputElement>('.hf-texts input')]
    expect(boxes.map(b => [b.name, b.checked, b.required])).toEqual([['info', false, false], ['marketing', false, false], ['ai_calls', false, false]])
    expect(document.querySelector('.hf-texts legend')!.textContent).toContain('Text messages and AI calls')

    const d1 = fakeD1()
    d1.sqlite.exec([...TABLES, ...BOOKING_TABLES, ...FORM_TABLES].join(';'))
    const env = { DB: d1, SIGN_KEY: 'test-sign-key' } as unknown as Env
    const seal = await sealOf(env, doc.texts!, { privacy: doc.privacyUrl, terms: doc.termsUrl })
    d1.sqlite.prepare('insert into docs values (?, ?)').run(`form:${form.id}`, JSON.stringify({ ...doc, seal }))

    const send = async (answers: Record<string, string>, flags: { info?: boolean; marketing?: boolean; aiCalls?: boolean }) => {
      const ticket = await newTicket(env, form.id, Date.now() - 3_000)
      const req = new Request(`https://acme.test/f/${form.id}`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain', 'cf-connecting-ip': '198.51.100.12', 'user-agent': 'Browser/2.0' },
        body: JSON.stringify({ id: crypto.randomUUID(), ticket, extra: '', rev: doc.rev, answers, ...flags, seal, said: JSON.stringify([doc.texts, { privacy: doc.privacyUrl, terms: doc.termsUrl }]), visit: { page: 'https://www.acme.test/quote' } }),
      })
      const res = await cloudForms(req, env, {} as never, `/f/${form.id}`)
      return { status: res!.status, body: await res!.json() as any }
    }

    const noPhone = await send({ name: 'Sam', phone: '' }, { aiCalls: true })
    expect(noPhone).toMatchObject({ status: 422, body: { errors: { phone: 'Add your phone number to get AI calls' } } })

    const yesTel = phone(), noTel = phone()
    expect((await send({ name: 'Anna Yes', phone: yesTel }, { info: false, marketing: false, aiCalls: true })).status).toBe(200)
    expect((await send({ name: 'Bob No', phone: noTel }, { info: true, marketing: false, aiCalls: false })).status).toBe(200)

    const pulled = d1.sqlite.prepare("select at, data from events where kind = 'form' order by n").all() as { at: number; data: string }[]
    for (const row of pulled) await takeForm(JSON.parse(row.data) as FormEvent, row.at)

    const anna = listContacts({ search: 'Anna Yes' }).rows[0]
    const bob = listContacts({ search: 'Bob No' }).rows[0]
    expect(aiCallConsentFor(anna.id, yesTel)).toMatchObject({ state: 'yes', how: 'form', page: 'https://www.acme.test/quote' })
    expect(getContact(anna.id).custom.ai_call_consent).toBe('yes')
    expect(aiCallHeldBack(anna.id, yesTel)).toBeNull()

    expect(aiCallConsentFor(bob.id, noTel)).toMatchObject({ state: 'no', how: 'form' })
    expect(getContact(bob.id).custom.ai_call_consent).toBe('none')
    expect(aiCallHeldBack(bob.id, noTel)).toContain('did not agree to AI calls')

    const rows = listAnswers(form.id).rows
    expect(rows.find(r => r.contactId === anna.id)!.answers).toEqual(expect.arrayContaining([{ field: 'texts_ai_calls', label: 'May make AI calls', type: 'consent', value: 'Yes' }]))
    expect(rows.find(r => r.contactId === bob.id)!.answers).toEqual(expect.arrayContaining([{ field: 'texts_ai_calls', label: 'May make AI calls', type: 'consent', value: 'No' }]))
  })

  it('can be taken back on their page or with STOP, and given again', async () => {
    const maya = person(), say = (how: string, agreed?: boolean) => req('POST', `/widget/ai-call-consent/${maya.id}`, { how, agreed })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    const later = () => vi.setSystemTime(Date.now() + 1_000)
    await say('On the phone'); later()
    expect((await say('They want no more AI calls', false)).body).toMatchObject({ state: 'stopped', how: 'you' }); later()
    expect([getContact(maya.id).custom.ai_call_consent, aiCallHeldBack(maya.id)]).toEqual(['none', expect.stringContaining('Maya wants no more AI calls')])
    expect((await say('Asked us to call again')).body.state).toBe('yes'); later()
    receiveMessage({ contactId: maya.id, channel: 'sms', from: maya.phone!, body: 'Stop.', provider: 'practice', providerId: `in-sms-${++n}` })
    await eventsSettled()
    expect([aiCallConsentOf(maya.id)?.state, aiCallConsentOf(maya.id)?.records.length, getContact(maya.id).custom.ai_call_consent]).toEqual(['stopped', 4, 'none'])
  })

  it('requires approval for always_ask API tokens trying to record AI call consent', async () => {
    const maya = person()
    const made = await req<{ key: string }>('POST', '/tokens', { name: 'Helper', asks: true })
    const res = await app.request(`http://localhost:4747/api/widget/ai-call-consent/${maya.id}`, {
      method: 'POST',
      headers: { host: 'localhost:4747', authorization: `Bearer ${made.body.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ how: 'Claimed by token' }),
    }, { door: 'home' })
    expect(res.status).toBe(403)
    expect(aiCallConsentOf(maya.id)).toBeNull()
  })
})

describe('automation AI call action', () => {
  const makeFlow = (prompt = 'Follow up with {{contact.first_name}} about their roof quote') => {
    const graph = { triggers: [{ id: 't1', type: 'manual', config: {} }], steps: [] as any[] }
    const step = newStep(graph, 'ai_call')
    step.config.prompt = prompt
    graph.steps.push(step)
    const wf = createWorkflow({ name: 'AI follow up', graph })
    return { wf, step }
  }

  it('places the call directly through Bluebox with rich context for consented leads, and skips leads without AI call consent', async () => {
    atNoon()
    await connect('MacContinuity')
    createField({ object: 'contact', name: 'Roof type', type: 'text' })
    const agreed = person({ firstName: 'Clara', custom: { roof_type: 'Metal standing seam' } })
    noteAiCallConsent(agreed.id, { how: 'you', phone: agreed.phone!, agreed: true, note: 'Checked box on intake form' })
    createNote({ contactId: agreed.id, body: 'Wants quote before Friday.' })
    receiveMessage({ contactId: agreed.id, channel: 'sms', from: agreed.phone!, body: 'Please call me after lunch about the metal roof.', provider: 'practice', providerId: `in-sms-${++n}` })

    const neverAsked = person({ firstName: 'Dan' })
    const declined = person({ firstName: 'Eva' })
    noteAiCallConsent(declined.id, { how: 'form', phone: declined.phone!, agreed: false, page: 'https://acme.test/quote' })
    const dnd = person({ firstName: 'Frank', dnd: { call: true } })
    noteAiCallConsent(dnd.id, { how: 'you', phone: dnd.phone!, agreed: true, note: 'Agreed earlier' })

    const { wf } = makeFlow()
    publish(wf.id)

    const rAgreed = enroll(wf.id, { contactId: agreed.id })!
    const rNever = enroll(wf.id, { contactId: neverAsked.id })!
    const rDeclined = enroll(wf.id, { contactId: declined.id })!
    const rDnd = enroll(wf.id, { contactId: dnd.id })!
    await workflowsSettled()

    const logOf = (runId: string) => db.select().from(workflowLogs).where(eq(workflowLogs.runId, runId)).all()
    expect(logOf(rAgreed.id)).toMatchObject([{ type: 'ai_call', status: 'done', detail: expect.stringContaining('Called Clara through Bluebox') }])
    expect(logOf(rNever.id)).toMatchObject([{ type: 'ai_call', status: 'skipped', detail: expect.stringContaining('Nobody has asked Dan yet whether they agree to AI calls') }])
    expect(logOf(rDeclined.id)).toMatchObject([{ type: 'ai_call', status: 'skipped', detail: expect.stringContaining('Eva gave a phone number but did not agree to AI calls') }])
    expect(logOf(rDnd.id)).toMatchObject([{ type: 'ai_call', status: 'skipped', detail: expect.stringContaining('asked not to be called') }])

    expect(bluebox.asked.filter(a => a.action === 'prepareCall')).toHaveLength(1)
    expect(bluebox.asked.map(a => a.action)).toEqual(['prepareCall', 'approveAndDial'])
    const objective = String(bluebox.asked.find(a => a.action === 'prepareCall')!.payload.objective)
    expect(objective.length).toBeLessThanOrEqual(LONGEST_BLUEBOX_CONTEXT)
    expect(objective).toContain('Follow up with Clara about their roof quote')
    expect(objective).toContain('Automation: AI follow up')
    expect(objective).toContain('Roof type: Metal standing seam')
    expect(objective).toContain('Wants quote before Friday.')
    expect(objective).toContain('Please call me after lunch about the metal roof.')

    const sid = bluebox.calls[0].callId
    bluebox.person.turn(sid, 'TurnAgent', 'Hi Clara, following up on your metal roof quote.')
    bluebox.person.turn(sid, 'TurnCaller', 'Friday morning works great.')
    await lookAfterBluebox()
    bluebox.person.end(sid)
    await lookAfterBluebox()
    const call = db.select().from(calls).where(eq(calls.providerSid, sid)).get()!
    expect(call).toMatchObject({ contactId: agreed.id, status: 'completed', transcript: expect.stringContaining('Friday morning works great.') })
    expect(db.select().from(messages).where(eq(messages.contactId, agreed.id)).all().some(m => m.channel === 'call' && m.provider === 'bluebox')).toBe(true)
    expect(db.select().from(activities).where(eq(activities.contactId, agreed.id)).all().some(a => a.type === 'ai_call_consent')).toBe(true)
  })

  it('warns in checkWorkflow when people in the automation never agreed to AI calls', async () => {
    await connect('MacContinuity')
    const unconsented = person({ firstName: 'Grace' })
    const { wf } = makeFlow()
    const { addPeople } = await import('../server/workflows/people.ts')
    addPeople(wf.id, { contactIds: [unconsented.id] })
    const check = checkWorkflow(wf.id)
    expect(check.warnings.map(w => w.message)).toContainEqual(expect.stringMatching(/never agreed to get AI calls/))
  })

  const agreedTo = (firstName: string, more: Parameters<typeof createContact>[0] = {}) => { const c = person({ firstName, ...more }); noteAiCallConsent(c.id, { how: 'you', phone: c.phone!, agreed: true, note: 'On paper' }); return c }
  const last = (runId: string) => db.select().from(workflowLogs).where(eq(workflowLogs.runId, runId)).all().at(-1)
  const afterwards = async (ms: number) => { vi.setSystemTime(Date.now() + ms); tick(); await workflowsSettled() }
  const dialed = () => bluebox.calls.filter(c => c.status !== 'CallKilled').map(c => c.destination)

  it('calls one after another, and everybody gets a turn', async () => {
    atNoon()
    await connect()
    const people = ['Ann', 'Ben', 'Cleo'].map(name => agreedTo(name)), { wf } = makeFlow()
    publish(wf.id)
    const runs = people.map(c => enroll(wf.id, { contactId: c.id })!)
    await workflowsSettled()
    expect(bluebox.calls.filter(c => c.status === 'CallLive')).toHaveLength(1)
    expect(runs.map(r => last(r.id)!.status).sort()).toEqual(['done', 'waiting', 'waiting'])
    expect(runs.map(r => last(r.id)!.detail).filter(d => d!.startsWith('Waiting'))).toEqual(Array(2).fill('Waiting for its turn, because Bluebox makes one call at a time'))
    for (let i = 0; i < 2; i++) { bluebox.person.endAll(); await afterwards(61_000) }
    expect(dialed().sort()).toEqual(people.map(c => c.phone).sort())
  })

  it('never calls somebody a second time when the answer of Bluebox got lost or the CRM closed', async () => {
    atNoon()
    await connect()
    bluebox.losesAnswer = true
    const hannah = agreedTo('Hannah'), { wf, step } = makeFlow()
    publish(wf.id)
    const run = enroll(wf.id, { contactId: hannah.id })!
    await workflowsSettled()
    expect(last(run.id)).toMatchObject({ status: 'done', detail: expect.stringMatching(/^Asked Bluebox to call Hannah/) })
    for (let i = 0; i < 3; i++) await afterwards(6 * 60_000)
    expect(dialed()).toEqual([hannah.phone])
    db.update(workflowRuns).set({ status: 'active', finishedAt: null, stepId: step.id, vars: { started: { stepId: step.id, at: Date.now(), id: 'x' } } }).where(eq(workflowRuns.id, run.id)).run()
    recoverRuns(); await afterwards(61_000)
    expect(db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id)).get()).toMatchObject({ status: 'failed', reason: expect.stringMatching(/may have been called/) })
    expect(dialed()).toEqual([hannah.phone])
  })

  it('waits until it is day where they are', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T10:00:00Z') })
    await connect()
    const early = agreedTo('Ivy', { timezone: 'America/Los_Angeles' }), { wf } = makeFlow()
    publish(wf.id)
    const run = enroll(wf.id, { contactId: early.id })!
    await workflowsSettled()
    expect(last(run.id)).toMatchObject({ status: 'waiting', detail: expect.stringContaining('when it is not too early or too late where they are') })
    expect(bluebox.asked).toEqual([])
    await afterwards(6 * 3_600_000 + 1_000)
    expect(dialed()).toEqual([early.phone])
  })

  it('marks what a lead wrote when it stands in what the call is about', async () => {
    atNoon()
    await connect()
    const jo = agreedTo('Jo', { jobTitle: '<b>Boss</b>' }), { wf } = makeFlow('Talk with {{contact.first_name}}, the {{contact.job_title}}')
    publish(wf.id)
    enroll(wf.id, { contactId: jo.id })
    await workflowsSettled()
    expect(String(bluebox.asked[0].payload.objective)).toMatch(/^Goal: Talk with Jo, the ‹b›Boss‹\/b›\n/)
  })

  it('never calls real Bluebox in practice mode, and waits cleanly when Bluebox is off', async () => {
    atNoon()
    await connect('MacContinuity')
    const agreed = agreedTo('Hannah'), ended: unknown[] = []
    onEvent(e => { if (e.type === 'call.completed') ended.push(e.contactId) })

    setSetting('practice_mode', true)
    const { wf } = makeFlow()
    publish(wf.id)
    const practiceRun = enroll(wf.id, { contactId: agreed.id })!
    await workflowsSettled()
    expect(db.select().from(workflowLogs).where(eq(workflowLogs.runId, practiceRun.id)).all()).toMatchObject([{ status: 'done', detail: expect.stringContaining('Practiced AI call') }])
    removeSetting('practice_mode')
    await req('PATCH', '/phone/bluebox', { mode: 'Rehearsal' })
    const rehearsed = enroll(wf.id, { contactId: agreed.id })!
    await workflowsSettled(); await eventsSettled()
    expect(last(rehearsed.id)).toMatchObject({ status: 'done', detail: expect.stringContaining('Practiced AI call') })
    expect([bluebox.asked, ended, db.select().from(calls).where(eq(calls.contactId, agreed.id)).all()]).toEqual([[], [], []])

    await req('PATCH', '/phone/bluebox', { mode: 'MacContinuity' })
    await bluebox.stop()
    const waitingRun = enroll(wf.id, { contactId: agreed.id })!
    await workflowsSettled()
    expect(db.select().from(workflowRuns).where(eq(workflowRuns.id, waitingRun.id)).get()!.status).toBe('waiting')
    expect(db.select().from(workflowLogs).where(eq(workflowLogs.runId, waitingRun.id)).all()).toMatchObject([{ status: 'waiting', detail: expect.stringMatching(/^Waiting for Bluebox until .*not running on this computer/) }])
    bluebox = await startFakeBluebox()
  })

  it('skips calling a number when a deleted contact with the same phone asked not to be called', async () => {
    atNoon()
    await connect('MacContinuity')
    const shared = phone()
    const gone = createContact({ firstName: 'Old', lastName: 'Owner', phone: shared, dnd: { call: true } })
    deleteContacts([gone.id])
    const fresh = createContact({ firstName: 'New', lastName: 'Contact' })
    db.update(contacts).set({ phone: shared }).where(eq(contacts.id, fresh.id)).run()
    noteAiCallConsent(fresh.id, { how: 'you', phone: shared, agreed: true, note: 'Form box' })

    const { wf } = makeFlow()
    publish(wf.id)
    const run = enroll(wf.id, { contactId: fresh.id })!
    await workflowsSettled()
    expect(db.select().from(workflowLogs).where(eq(workflowLogs.runId, run.id)).all()).toMatchObject([{ type: 'ai_call', status: 'skipped', detail: expect.stringContaining('asked not to be called') }])
    expect(bluebox.asked).toEqual([])
  })
})
