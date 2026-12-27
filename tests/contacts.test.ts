import { eq, like } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { matchesCondition } from '../shared/conditions.ts'
import { byFolder, companyFields } from '../shared/fields.ts'
import { fieldInput } from '../shared/inputs.ts'
import type { Contact, Operator, WorkflowGraph } from '../shared/types.ts'
import { approve, listApprovals, requestApproval } from '../server/ai/approvals.ts'
import { app } from '../server/app.ts'
import { companies, db, messages, smartLists, sqlite, workflowRuns } from '../server/db/index.ts'
import { addSampleData, removeSampleData } from '../server/db/sample.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onChanged, onEvent, type CrmEvent } from '../server/lib/bus.ts'
import { formatPhone, normalizePhone } from '../server/lib/phone.ts'
import { getSetting, setSetting } from '../server/lib/settings.ts'
import { bookAppointment, deleteAppointment, listCalendars, updateAppointment } from '../server/services/calendars.ts'
import { createCompany, getCompany, listCompanies, updateCompany } from '../server/services/companies.ts'
import { checkMany, dismissDuplicates, findDuplicates, importContacts, messageMany, stopMany } from '../server/services/contact-bulk.ts'
import { createContact, findContact, findExisting, getContact, listContacts, mergeContacts, updateContact } from '../server/services/contacts.ts'
import { createField, createValue, deleteField, deleteValue, listFields, orderFields, updateField, usersOf } from '../server/services/fields.ts'
import { deleteSmartList, listSmartLists, orderSmartLists, saveSmartList } from '../server/services/lists.ts'
import { ensureConversation, listConversations, listMessages, updateConversation, type ConversationViewName } from '../server/services/conversations.ts'
import { receiveMessage, retryMessage, sendMessage } from '../server/services/messages.ts'
import { listPipelines, createOpportunity, listOpportunities } from '../server/services/opportunities.ts'
import { search } from '../server/services/search.ts'
import { decodeCsv, guessTargets, importTargets, isDayFirst, readCsv, toCsv, toRow } from '../web/src/features/contacts/csv.ts'
import { addTag, listTags, mergeTag, resolveTag, tagMany, updateTag } from '../server/services/tags.ts'
import { createNote, deleteNote } from '../server/services/tasks.ts'
import { tick, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { enroll } from './enroll.ts'
import { createWorkflow, deleteWorkflow, publish, saveWorkflow, unpublish } from '../server/workflows/store.ts'
import { deleteContacts, deleteOpportunity } from '../server/services/trash.ts'

/** These are about other things, so they send whatever the time is. */
const ANY_HOUR = { window: null }

const events: CrmEvent[] = []
let n = 0
const phone = () => `+1415555${String(3000 + ++n)}`
const DAY = 86_400_000
const where = (field: string, op: Operator, value?: unknown) => ({ match: 'all' as const, conditions: [{ field, op, value }] })
const says = (from: string, body = 'Hello?') => receiveMessage({ channel: 'sms', from, body, provider: 'practice', providerId: crypto.randomUUID() })!
const sentTo = (c: { id: string }) => listMessages({ contactId: c.id }).filter(m => m.direction === 'out').map(m => m.body)
const flow = (triggers: WorkflowGraph['triggers'], steps: WorkflowGraph['steps']) => publish(createWorkflow({ name: `Flow ${++n}`, settings: ANY_HOUR, graph: { triggers, steps } }).id)
const text = (body: string, config = {}) => ({ id: 'send_sms_1', type: 'send_sms', config: { body, ...config } })
const pause = { id: 'wait_1', type: 'wait', config: { mode: 'duration', duration: { amount: 1, unit: 'days' } } }
const runsOf = (c: { id: string }) => db.select().from(workflowRuns).where(eq(workflowRuns.contactId, c.id)).all()
beforeAll(() => { seed(); onEvent(e => { events.push(e) }); onEvent(onCrmEvent) })
beforeEach(async () => { await eventsSettled(); events.length = 0 })
const req = (method: string, path: string, body?: unknown) =>
  app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })

/** What this really took, in ms. The clock on the wall also counts what other programs do meanwhile. */
const worked = (since: NodeJS.CpuUsage) => { const { user, system } = process.cpuUsage(since); return (user + system) / 1000 }

describe('sorting', () => {
  it('keeps blanks last in both directions and sorts custom fields', () => {
    const ids = [['Zed', 'B corp', 'x'], ['amy', null, 'b'], ['Bob', 'a corp', null]].map(([name, companyName, plan]) => createContact({ name: `${name} Sort`, email: `${name}@sort.test`, companyName: companyName ?? undefined, custom: plan ? { score: plan } : {} }).id)
    const order = (sort: string, dir: 'asc' | 'desc') => listContacts({ search: '@sort.test', sort, dir }).ids.map(id => ids.indexOf(id))
    expect(order('name', 'asc')).toEqual([1, 2, 0])
    expect(order('companyName', 'asc')).toEqual([2, 0, 1])
    expect(order('companyName', 'desc')).toEqual([0, 2, 1])
    expect(order('custom.score', 'desc')).toEqual([0, 1, 2])
  })
})

describe('import', () => {
  it('adds, updates without erasing, and explains problems', async () => {
    const existing = createContact({ name: 'Ines Import', email: 'ines@import.test', jobTitle: 'Owner', tags: ['keep-me'] })
    await eventsSettled(); events.length = 0
    const p = phone()
    const out = importContacts({
      updateExisting: true, tags: ['imported'], source: 'CSV import',
      rows: [
        { name: 'New Person', email: 'new@import.test', companyName: 'Import Co', tags: ['vip'] },
        { name: 'Ines Import', email: 'INES@import.test', phone: p, jobTitle: '', city: 'Reno' },
        { name: 'Bad Phone', email: 'bad@import.test', phone: '12' },
        { name: 'New Person', email: 'new@import.test', city: 'Austin' },
        { jobTitle: 'Nobody' },
      ],
    })
    expect(out).toMatchObject({ skipped: 0, problems: [{ row: 3, reason: expect.stringMatching(/not a valid phone/) }, { row: 5, reason: expect.stringMatching(/No name/) }] })
    expect(out.added).toHaveLength(2)
    expect(getContact(existing.id)).toMatchObject({ jobTitle: 'Owner', city: 'Reno', phone: p })
    expect(getContact(existing.id).tags.map(t => t.name).sort()).toEqual(['imported', 'keep-me'])
    expect(getContact(out.added[0])).toMatchObject({ companyName: 'Import Co', city: 'Austin', source: 'CSV import' })
    expect(getContact(out.added[0]).tags.map(t => t.name).sort()).toEqual(['imported', 'vip'])
    await eventsSettled()
    expect(events.length).toBeGreaterThan(0)
    expect(events.every(e => e.depth >= 99)).toBe(true)
  })
  it('leaves existing people alone unless asked, and keeps a second address as an extra one', () => {
    const p = phone(), c = createContact({ name: 'Two Mails', email: 'one@import.test', phone: p })
    expect(importContacts({ rows: [{ phone: p, email: 'two@import.test' }] })).toMatchObject({ skipped: 1, added: [], updated: [] })
    expect(getContact(c.id).additionalEmails).toEqual([])
    importContacts({ rows: [{ phone: p, email: 'two@import.test' }], updateExisting: true })
    expect(getContact(c.id)).toMatchObject({ email: 'one@import.test', additionalEmails: ['two@import.test'] })
  })
  it('reports two addresses in one cell, and does not take a first name for a whole one', () => {
    const dan = createContact({ name: 'Dan Okafor', email: 'dan.o@import.test' })
    const out = importContacts({ rows: [{ name: 'Two In One', email: 'a1@b.test;c1@d.test' }, { name: 'Dan', email: 'dan.o@import.test' }], updateExisting: true })
    expect(out.problems).toMatchObject([{ row: 1, reason: expect.stringMatching(/not a valid email/) }])
    expect(getContact(out.added[0]).email).toBeNull()
    expect(getContact(dan.id)).toMatchObject({ firstName: 'Dan', lastName: 'Okafor' })
    importContacts({ rows: [{ name: 'Daniel Okoro', email: 'dan.o@import.test' }], updateExisting: true })
    expect(getContact(dan.id)).toMatchObject({ firstName: 'Daniel', lastName: 'Okoro' })
  })
  it('does not join two different people', () => {
    const p = phone()
    createContact({ name: 'Left Side', email: 'left@import.test' }); createContact({ name: 'Right Side', phone: p })
    const out = importContacts({ rows: [{ email: 'left@import.test', phone: p, city: 'Nowhere' }], updateExisting: true })
    expect(out.updated).toEqual([])
    expect(out.problems[0].reason).toMatch(/belongs to Left Side but the phone belongs to Right Side/)
  })
  it('keeps two people who share a number apart', () => {
    const office = phone(), first = createContact({ name: 'Émile Office', email: 'emile@import.test', phone: office })
    const out = importContacts({ rows: [{ name: 'Ana Office', email: 'ana@import.test', phone: office }, { name: 'Emile Office', phone: office, city: 'Reno' }], updateExisting: true })
    expect(out).toMatchObject({ added: { length: 1 }, updated: [first.id], problems: [{ row: 1, reason: expect.stringMatching(/already belongs to Émile Office, so it was left out/) }] })
    expect(getContact(out.added[0])).toMatchObject({ name: 'Ana Office', email: 'ana@import.test', phone: null })
    expect(getContact(first.id)).toMatchObject({ email: 'emile@import.test', phone: office, city: 'Reno' })
    expect([formatPhone('+442079460958'), formatPhone(office)]).toEqual(['+44 20 7946 0958', expect.stringMatching(/^\(\d{3}\) \d{3}-\d{4}$/)])
    // The same file again changes nothing.
    expect(importContacts({ rows: [{ name: 'Ana Office', email: 'ana@import.test', phone: office }], updateExisting: true })).toMatchObject({ added: [], updated: [out.added[0]] })
  })
  it('takes other phones and emails, and one bad one does not cost the row', () => {
    const [main, home, taken] = [phone(), phone(), phone()]
    createContact({ name: 'Has It', phone: taken })
    const out = importContacts({ rows: [{ name: 'Mo Phones', phone: main, additionalPhones: [home, 'call me', taken, main], additionalEmails: ['mo@import.test'] }, { name: 'Mo Phones', phone: home, additionalPhones: [main] }], updateExisting: true })
    expect(out.problems.map(p => p.reason)).toEqual([expect.stringMatching(/"call me" is not a valid phone/), expect.stringMatching(/already belongs to Has It/)])
    expect(out.added).toHaveLength(1)
    // The only email is the main one, whichever column it came from.
    expect(getContact(out.added[0])).toMatchObject({ phone: main, additionalPhones: [home], email: 'mo@import.test', additionalEmails: [] })
  })
  it('handles thousands of rows quickly', () => {
    const rows = Array.from({ length: 3000 }, (_, i) => ({ name: `Bulk ${i}`, email: `bulk${i}@import.test`, phone: `+1628${2000000 + i}` }))
    const start = process.cpuUsage()
    expect(importContacts({ rows, tags: ['bulk'] }).added).toHaveLength(3000)
    expect(worked(start)).toBeLessThan(6000)
  }, 20_000)
})

describe('duplicates', () => {
  it('finds likely duplicates and remembers "not a duplicate"', () => {
    const co = createCompany({ name: 'Dupe Co' })
    const a = createContact({ name: 'Daniel Dupe', email: 'dan1@dupe.test', companyId: co.id }), b = createContact({ name: 'Dan Dupe', phone: phone(), companyId: co.id }), c = createContact({ name: 'daniel dupe', email: 'dan2@dupe.test' })
    const mine = () => findDuplicates().filter(g => g.contacts.some(x => [a.id, b.id, c.id].includes(x.id))).map(g => [g.reason, g.contacts.map(x => x.id).sort()])
    expect(mine()).toEqual([['Same name', [a.id, c.id].sort()], ['Similar name, same company', [a.id, b.id].sort()]])
    dismissDuplicates([a.id, c.id])
    expect(mine().map(g => g[0])).toEqual(['Similar name, same company'])
  })
  it('merges with the chosen values and loses no address', () => {
    const p = phone()
    const keep = createContact({ name: 'Kay Keep', email: 'kay@dupe.test', jobTitle: 'CEO', custom: { industry: 'Law Firms' } })
    const other = createContact({ name: 'K Other', email: 'k@dupe.test', phone: p, jobTitle: 'Founder', city: 'Reno', custom: { industry: 'Real Estate' } })
    const merged = mergeContacts(keep.id, other.id, ['jobTitle', 'email', 'custom.industry'])
    expect(merged).toMatchObject({ name: 'Kay Keep', jobTitle: 'Founder', city: 'Reno', email: 'k@dupe.test', additionalEmails: ['kay@dupe.test'], phone: p, custom: { industry: 'Real Estate' } })
  })
  it('warns before adding someone who is already there', () => {
    const c = createContact({ name: 'Already Here', email: 'here@dupe.test' })
    expect(findExisting({ email: 'HERE@dupe.test', name: 'Already Here' })).toMatchObject([{ contact: { id: c.id }, match: 'email' }])
    expect(findExisting({ name: 'already here' })).toMatchObject([{ contact: { id: c.id }, match: 'name' }])
    expect(findExisting({ name: 'Already' })).toEqual([])
    expect(() => updateContact(c.id, { email: 'not an email' })).toThrow(/not a valid email/)
  })
})

describe('messaging many people', () => {
  it('skips people who cannot be contacted, fills in names and can be stopped', async () => {
    const a = createContact({ name: 'Ann Many', phone: phone() }), b = createContact({ name: 'Ben Many', phone: phone(), dnd: { sms: true } }), c = createContact({ name: 'Cat Many', email: 'cat@many.test' }), d = createContact({ phone: phone() })
    const input = { ids: [a.id, b.id, c.id, d.id], channel: 'sms' as const, body: 'Hi {{contact.first_name}}!' }
    expect(checkMany(input)).toMatchObject({ ready: [a.id, d.id], optedOut: 1, noAddress: 1, blanks: [{ tag: 'contact.first_name', count: 1 }], example: { body: 'Hi Ann!\nReply STOP to opt out.' } })
    const { messageIds: sent, skipped } = await messageMany(input)
    expect(sent).toHaveLength(2)
    expect(skipped).toEqual([])
    const [m] = listMessages({ contactId: a.id })
    expect(m).toMatchObject({ body: 'Hi Ann!\nReply STOP to opt out.', status: 'scheduled' })
    expect(listMessages({ contactId: d.id })[0].scheduledAt! - m.scheduledAt!).toBe(1000)
    expect(listMessages({ contactId: b.id })).toHaveLength(0)
    expect(stopMany(sent)).toBe(2)
    expect(listMessages({ contactId: a.id })).toHaveLength(0)
  })
  it('writes amounts and days the way people do', async () => {
    createField({ object: 'contact', name: 'Fee', type: 'money' }); createField({ object: 'contact', name: 'Renews', type: 'date' })
    const c = createContact({ name: 'Ann Words', phone: phone(), custom: { fee: 1200.5, renews: '2027-03-03' } })
    const { messageIds } = await messageMany({ ids: [c.id], channel: 'sms', body: '{{contact.fee}} until {{contact.renews}}' })
    expect(listMessages({ contactId: c.id })[0]).toMatchObject({ body: '$1,200.50 until March 3, 2027\nReply STOP to opt out.' })
    stopMany(messageIds)
  })
  it('gives the messages of one send the same id, so the rest can be stopped later', async () => {
    const people = [1, 2].map(i => createContact({ name: `Batch ${i}`, phone: phone() }))
    const { messageIds } = await messageMany({ ids: people.map(p => p.id), channel: 'sms', body: 'Hi' })
    const [a, b] = people.map(p => listMessages({ contactId: p.id })[0])
    expect(a.source).toBe('me')
    expect(a.runId).toBeTruthy()
    expect(b.runId).toBe(a.runId)
    stopMany(messageIds)
  })
  it('puts names into emails as plain text, never as markup', async () => {
    const x = createContact({ name: '<img src=x onerror=1> Hax', email: 'hax@many.test' })
    const { messageIds: sent } = await messageMany({ ids: [x.id], channel: 'email', subject: 'Hi', body: '', html: '<p>Hi {{contact.name}}</p>' })
    const { html } = db.select({ html: messages.html }).from(messages).where(eq(messages.id, sent[0])).get()!
    expect(html).toContain('&lt;img')
    expect(html).not.toContain('<img')
    stopMany(sent)
  })
  it('leaves out whoever it cannot be sent to and still reaches everyone else', async () => {
    const [a, b, c] = [['Ann Skip', 'ann@skip.test'], ['Joe Skip', 'joe@gmail'], ['Zed Skip', 'zed@skip.test']].map(([name, email]) => createContact({ name, email }))
    const email = { ids: [a.id, b.id, c.id], channel: 'email' as const, subject: 'Hi', body: '', html: '<p>Hi</p>' }
    expect(checkMany(email)).toMatchObject({ ready: [a.id, c.id], noAddress: 1 })
    stopMany((await messageMany(email)).messageIds)
    const [d, e, f] = ['10% off', undefined, '20% off'].map((offer, i) => createContact({ name: `Offer ${i}`, phone: phone(), custom: offer ? { offer } : {} }))
    const blank = await messageMany({ ids: [d.id, e.id, f.id], channel: 'sms', body: '{{contact.offer}}' })
    expect(blank).toMatchObject({ messageIds: { length: 2 }, skipped: [{ name: 'Offer 1', reason: 'Message is empty' }] })
    const [first, last] = [d, f].map(x => listMessages({ contactId: x.id })[0].scheduledAt!)
    expect(last - first).toBe(1000)
    stopMany(blank.messageIds)
    await expect(messageMany({ ids: [e.id], channel: 'sms', body: '{{contact.offer}}' })).rejects.toThrow(/empty/)
  })
  it('stays quick with many companies', () => {
    const cos = db.insert(companies).values(Array.from({ length: 3000 }, (_, i) => ({ name: `Quick Co ${i}` }))).returning({ id: companies.id }).all()
    const ids = cos.slice(0, 400).map((co, i) => createContact({ name: `Quick ${i}`, email: `quick${i}@many.test`, companyId: co.id }).id)
    const start = process.cpuUsage()
    expect(checkMany({ ids, channel: 'email', subject: '', body: 'Hi {{contact.first_name}} at {{company.name}}' })).toMatchObject({ blanks: [], example: { body: 'Hi Quick at Quick Co 0' } })
    expect(worked(start)).toBeLessThan(1000)
    db.delete(companies).where(like(companies.name, 'Quick Co %')).run()
  })
})

describe('tags', () => {
  it('tags many people and reports only who changed', () => {
    const a = createContact({ name: 'Tag A', email: 'a@tag.test', tags: ['bulk-one'] }), b = createContact({ name: 'Tag B', email: 'b@tag.test' })
    expect(tagMany([a.id, b.id], 'bulk-one', true)).toEqual([b.id])
    expect(tagMany([a.id, b.id], 'bulk-one', false)).toEqual([a.id, b.id])
  })
  it('merges tags everywhere they are used', () => {
    const from = resolveTag('merge-from'), into = resolveTag('merge-into')
    const both = createContact({ name: 'Both', email: 'both@tag.test', tags: ['merge-from', 'merge-into'] }), one = createContact({ name: 'One', email: 'onetag@tag.test', tags: ['merge-from'] })
    const list = saveSmartList({ name: 'Uses tag', filters: { match: 'all', conditions: [{ field: 'contact.tag_ids', op: 'includes_any', value: [from.id] }] } })
    mergeTag(from.id, into.id)
    expect([both, one].map(c => getContact(c.id).tags.map(t => t.name))).toEqual([['merge-into'], ['merge-into']])
    expect(listTags().find(t => t.id === from.id)).toBeUndefined()
    expect(listContacts({ filters: listSmartLists().find(l => l.id === list.id)!.filters }).ids.sort()).toEqual([both.id, one.id].sort())
  })
  it('says how many lists use a tag', () => {
    const tag = resolveTag('in-a-list')
    saveSmartList({ name: 'Tagged', filters: where('contact.tag_ids', 'includes_any', [tag.id]) })
    expect(listTags().find(t => t.id === tag.id)).toMatchObject({ listCount: 1, workflowCount: 0 })
  })
  it('refuses a name that is taken', () => {
    const a = resolveTag('name-a'); resolveTag('name-b')
    expect(() => updateTag(a.id, { name: 'NAME-B' })).toThrow(/already a tag/)
    expect(updateTag(a.id, { name: 'Name-A' }).name).toBe('Name-A')
  })
})

describe('custom fields', () => {
  it('says what still uses a field or value that is deleted', () => {
    const f = createField({ object: 'contact', name: 'Used', type: 'text' }), v = createValue({ name: 'Used link', value: 'x' })
    createField({ object: 'contact', name: 'Used not', type: 'text' })
    const list = saveSmartList({ name: 'Uses it', filters: { match: 'all', conditions: [{ field: 'contact.used', op: 'is', value: 'x' }] } }), other = saveSmartList({ name: 'Uses another', filters: { match: 'all', conditions: [{ field: 'contact.used_not', op: 'is', value: 'x' }] } })
    const w = createWorkflow({ name: 'Links it', settings: ANY_HOUR, graph: { triggers: [], steps: [{ id: 's1', type: 'send_sms', config: { body: '{{custom_values.used_link}}' } }] } })
    expect([deleteField(f.id), deleteValue(v.id)]).toEqual([{ usedBy: ['Uses it'] }, { usedBy: ['Links it'] }])
    deleteSmartList(list.id); deleteSmartList(other.id); deleteWorkflow(w.id)
  })
  it('says what still uses a stage', () => {
    const [used, other] = listPipelines()[0].stages
    const w = createWorkflow({ name: 'Moves them', settings: ANY_HOUR, graph: { triggers: [], steps: [{ id: 's1', type: 'move_opportunity', config: { stageId: used.id } }] } })
    expect([usersOf(used.id), usersOf(other.id)]).toEqual([['Moves them'], []])
    deleteWorkflow(w.id)
  })
  it('makes a tag for any name', () => {
    const key = (name: string) => createField({ object: 'contact', name, type: 'text' }).key
    expect([key('Numéro de client'), key('ID')]).toEqual(['numero_de_client', 'id_field'])
    expect(key('東京')).toMatch(/^field_\w{8}$/)
    expect(() => key(' ')).toThrow(/needs a name/)
  })
  it('makes no second field for something every contact has, whatever its name inside is', () => {
    for (const name of ['Birthday', ' birthday ', 'Street address', 'Email']) expect(() => createField({ object: 'contact', name, type: 'text' }), name).toThrow('already a built-in field')
    // Undo brings one back that was made before.
    expect(createField({ object: 'contact', name: 'Birthday', type: 'date', key: 'birthday' }).key).toBe('birthday')
  })
  it('renames a choice on every record that has it', () => {
    const f = createField({ object: 'contact', name: 'Tier', type: 'select', options: ['Gold', 'Silver'] })
    const c = createContact({ name: 'Tiered', email: 'tier@field.test', custom: { tier: 'Gold' } }), other = createContact({ name: 'Tiered 2', email: 'tier2@field.test', custom: { tier: 'Silver' } })
    updateField(f.id, { options: ['Platinum', 'Silver'], renames: { Gold: 'Platinum' } })
    expect([getContact(c.id).custom.tier, getContact(other.id).custom.tier]).toEqual(['Platinum', 'Silver'])
  })
  it('renames a choice in lists, workflows and for people already waiting on it', async () => {
    const f = createField({ object: 'contact', name: 'Trade', type: 'select', options: ['Law Firms', 'Dentists'] }), kinds = createField({ object: 'contact', name: 'Kinds', type: 'multiselect', options: ['Law Firms', 'New'] })
    const c = createContact({ name: 'Lawyer', phone: phone(), custom: { trade: 'Law Firms' } }), waits = createContact({ name: 'Waits', phone: phone() })
    const [yes, no] = (['includes_any', 'includes_none'] as const).map(op => saveSmartList({ name: op, filters: where('contact.trade', op, ['Law Firms']) }))
    const sets = flow([{ id: 't1', type: 'note_added', config: {} }], [{ id: 'update_fields_1', type: 'update_fields', config: { values: [{ field: 'contact.trade', value: 'law firms' }, { field: 'contact.kinds', value: 'New,Law Firms' }] } }])
    const skips = flow([{ id: 't1', type: 'note_added', config: {}, filters: where('contact.trade', 'includes_none', ['Law Firms']) }], [text('Not for lawyers')])
    const until = flow([{ id: 't1', type: 'manual', config: {} }], [{ id: 'wait_until_1', type: 'wait_until', config: { filters: where('contact.trade', 'includes_any', ['Law Firms']), timeout: { amount: 7, unit: 'days' } }, branches: [{ id: 'met', name: 'Met', steps: [text('You are one now')] }, { id: 'timeout', name: 'Late', steps: [] }] }])
    enroll(until.id, { contactId: waits.id }); await workflowsSettled()
    updateField(f.id, { options: ['Legal', 'Dentists'], renames: { 'Law Firms': 'Legal' } })
    updateField(kinds.id, { options: ['Legal', 'New'], renames: { 'Law Firms': 'Legal' } })
    const has = (id: string) => listContacts({ filters: db.select().from(smartLists).where(eq(smartLists.id, id)).get()!.filters }).ids.includes(c.id)
    expect([has(yes.id), has(no.id)]).toEqual([true, false])
    createNote({ contactId: c.id, body: 'x' }); updateContact(waits.id, { custom: { trade: 'Legal' } }); await workflowsSettled()
    expect(runsOf(c)).toMatchObject([{ workflowId: sets.id, status: 'completed' }])
    expect(getContact(c.id).custom).toEqual({ trade: 'Legal', kinds: ['New', 'Legal'] })
    expect(sentTo(waits)).toEqual(['You are one now'])
    for (const w of [sets, skips, until]) unpublish(w.id, true)
  })
  it('saves the order', () => {
    const reversed = listFields('contact').map(f => f.id).reverse()
    orderFields(reversed)
    expect(listFields('contact').map(f => f.id)).toEqual(reversed)
  })
  it('keeps a field in its folder, whatever else changes', () => {
    const inFolder = () => listFields('company').filter(f => f.folder).map(f => `${f.folder}: ${f.name}`), read = (body: object) => fieldInput.partial().parse(body)
    const [vat, terms] = ['VAT', 'Terms'].map(name => createField({ object: 'company', name, folder: 'Billing' })), size = createField({ object: 'company', name: 'Floors' })
    expect(companyFields({ customFields: listFields(), tags: [], pipelines: [] }).filter(f => f.folder).map(f => [f.path, f.folder])).toEqual([['company.vat', 'Billing'], ['company.terms', 'Billing']])
    updateField(vat.id, read({ name: 'VAT number' }))
    orderFields([terms.id, size.id, vat.id])
    expect(inFolder()).toEqual(['Billing: Terms', 'Billing: VAT number'])
    updateField(terms.id, read({ folder: ' ' }))
    expect(inFolder()).toEqual(['Billing: VAT number'])
    orderFields([size.id, vat.id, terms.id], { [size.id]: 'Building', [terms.id]: 'Billing' })
    expect(inFolder()).toEqual(['Building: Floors', 'Billing: VAT number', 'Billing: Terms'])
    expect(byFolder(listFields('company')).map(([name]) => name).filter(Boolean)).toEqual(['Building', 'Billing'])
    for (const f of [vat, terms, size]) deleteField(f.id)
  })
})

describe('smart lists', () => {
  it('saves filters, columns and sort together, reorders and deletes', () => {
    const list = saveSmartList({ name: 'Sorted', columns: ['email'], sort: { by: 'name', dir: 'desc' } })
    expect(listSmartLists().find(l => l.id === list.id)).toMatchObject({ columns: ['email'], sort: { by: 'name', dir: 'desc' } })
    saveSmartList({ id: list.id, name: 'Renamed' })
    expect(listSmartLists().find(l => l.id === list.id)).toMatchObject({ name: 'Renamed', sort: { by: 'name' } })
    orderSmartLists([list.id, ...listSmartLists().map(l => l.id).filter(id => id !== list.id)])
    expect(listSmartLists()[0].id).toBe(list.id)
    deleteSmartList(list.id)
    expect(listSmartLists().some(l => l.id === list.id)).toBe(false)
    // Undo brings back the same one, for the workflows that run on it. A late rename of a deleted list does not.
    expect(() => saveSmartList({ id: list.id, name: 'Late' })).toThrow(/not found|no longer/i)
    const { id, name, filters, columns, sort } = list
    saveSmartList({ id, name, filters, columns, sort })
    expect(listSmartLists().find(l => l.id === id)).toMatchObject({ name: 'Sorted', columns: ['email'], sort: { by: 'name' } })
    deleteSmartList(id)
  })
})

describe('companies', () => {
  it('shows what happened with its people, and clears blank custom values', async () => {
    const co = createCompany({ name: 'Timeline Co' })
    createContact({ name: 'Works There', email: 'w@timeline.test', companyId: co.id })
    const rows = await (await req('GET', `/activities?companyId=${co.id}`)).json()
    expect(rows.map((r: { type: string }) => r.type).sort()).toEqual(['company_created', 'contact_created'])
    updateCompany(co.id, { custom: { plan: 'Pro' } })
    expect(updateCompany(co.id, { custom: { plan: null } }).custom).toEqual({})
    expect(getCompany(co.id).contactCount).toBe(1)
  })
})

describe('the timeline', () => {
  const lines = async (id: string) => (await (await app.request(`http://localhost:4747/api/activities?contactId=${id}`, { headers: { host: 'localhost:4747', 'x-crm': '1' } }, { door: 'home' })).json() as { type: string; title: string }[])
  it('says when do not disturb was changed by hand, and by whom it was asked for', async () => {
    // On a quick computer all of it happens in the same millisecond, and still stands in the order it happened.
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now()), c = createContact({ name: 'Dee Quiet', phone: phone() })
    updateContact(c.id, { dnd: { sms: true, call: true } })
    updateContact(c.id, { dnd: { sms: false, call: true } })
    says(c.phone!, 'STOP'); says(c.phone!, 'STOP')
    now.mockRestore()
    expect((await lines(c.id)).filter(a => a.type === 'dnd').map(a => a.title).reverse()).toEqual(['Texts and calls turned off', 'Texts turned back on', 'Replied STOP. Texts turned off'])
  })
  it('forgets a note and an appointment that were deleted', async () => {
    const c = createContact({ name: 'Dee Late' })
    const note = createNote({ contactId: c.id, body: 'Written about the wrong person' })
    createNote({ contactId: c.id, body: 'Right person' })
    const appt = bookAppointment({ calendarId: listCalendars()[0].id, contactId: c.id, startAt: Date.now() + DAY })
    updateAppointment(appt.id, { startAt: Date.now() + 2 * DAY })
    deleteNote(note.id); deleteAppointment(appt.id)
    expect((await lines(c.id)).map(a => a.type).sort()).toEqual(['contact_created', 'note_created'])
  })
})

describe('routes', () => {
  it('validates and answers', async () => {
    expect((await req('POST', '/contacts/import', { rows: [] })).status).toBe(400)
    expect(await (await req('GET', '/contacts/existing?email=nobody@nowhere.test')).json()).toEqual([])
    expect((await req('GET', '/contacts/duplicates')).status).toBe(200)
    const c = createContact({ name: 'Route Tag', email: 'route@tag.test' })
    expect(await (await req('POST', '/contacts/tags', { ids: [c.id], add: ['route-tag'] })).json()).toEqual({ changed: [c.id] })
  })
})

describe('extra phones and emails', () => {
  it('refuses wrong ones and ones that belong to someone else', () => {
    const [a, b] = [phone(), phone()]
    const kim = createContact({ name: 'Kim Extra', phone: a }), lee = createContact({ name: 'Lee Extra', phone: b })
    expect(() => updateContact(kim.id, { additionalPhones: ['12'] })).toThrow(/not a valid phone/)
    expect(() => updateContact(kim.id, { additionalEmails: ['nope'] })).toThrow(/not a valid email/)
    expect(() => updateContact(kim.id, { additionalPhones: [b] })).toThrow(/Lee Extra already has that phone/)
    const extra = phone()
    updateContact(lee.id, { additionalPhones: [extra, extra] })
    // Making an extra number the main one swaps them.
    expect(updateContact(lee.id, { phone: extra, additionalPhones: [b] })).toMatchObject({ phone: extra, additionalPhones: [b] })
  })
})

describe('spreadsheets', () => {
  const field = (name: string, type: any, options: string[] = []) => ({ id: name, object: 'contact' as const, name, key: name.toLowerCase().replaceAll(' ', '_'), type, options, position: 0, folder: null, createdAt: 0 })
  const fields = [field('Budget', 'money'), field('Renewal', 'date'), field('Plan', 'select', ['Gold', 'Silver']), field('Paid', 'checkbox')]
  const targets = importTargets(fields)
  it('matches columns by heading, then by what is in them', () => {
    const sheet = readCsv('First Name,Last Name,E-mail Address,Cell,Organization,Reach me at,Budget,Notes\nAda,Byron,ada@x.test,(415) 555-0100,Engines,ada2@x.test,"$1,200",hi')
    expect(guessTargets(sheet, targets)).toEqual(['firstName', 'lastName', 'email', 'phone', 'companyName', null, 'custom.budget', null])
    expect(guessTargets(readCsv('Who,Reach\nAda,ada@x.test\nBo,bo@x.test'), targets)).toEqual([null, 'email'])
  })
  it('reads what Google Contacts, Outlook, HighLevel, HubSpot and Mailchimp save', () => {
    const read = (csv: string) => { const sheet = readCsv(csv), lost: string[] = []; const row = toRow(sheet.rows[0], guessTargets(sheet, targets), targets, [], (t, v) => lost.push(`${t.label}: ${v}`)); expect(lost).toEqual([]); return row }
    expect(read('First Name,Last Name,Organization Name,Labels,E-mail 1 - Label,E-mail 1 - Value,E-mail 2 - Value,Phone 1 - Label,Phone 1 - Value,Website 1 - Value\nAna,Lima,Lima Studio,Friends ::: * myContacts,* Work,ana@example.com ::: ana2@example.com,home@example.com,Mobile,(415) 555-0123 ::: (415) 555-0124,https://example.com ::: https://example.org'))
      .toEqual({ firstName: 'Ana', lastName: 'Lima', companyName: 'Lima Studio', tags: ['Friends'], email: 'ana@example.com', additionalEmails: ['ana2@example.com', 'home@example.com'], phone: '(415) 555-0123', additionalPhones: ['(415) 555-0124'], website: 'https://example.com' })
    expect(read('First Name,Labels\nBo,* myContacts')).toMatchObject({ firstName: 'Bo', tags: [] })
    expect(read('First Name,Last Name,Title,E-mail Address,E-mail 2 Address,Mobile Phone,Business Phone,Job Title,Categories,Web Page\nBo,Hale,Mr.,bo@example.com,bo2@example.com,(415) 555-0102,(415) 555-0103,CEO,Client;VIP,example.org'))
      .toEqual({ firstName: 'Bo', lastName: 'Hale', email: 'bo@example.com', additionalEmails: ['bo2@example.com'], phone: '(415) 555-0102', additionalPhones: ['(415) 555-0103'], jobTitle: 'CEO', tags: ['Client', 'VIP'], website: 'example.org' })
    expect(read('Contact Id,Phone,Email,Tags,Additional Emails,Additional Phones\nx,+14155550105,di@example.com,"vip,hot","di2@example.com,di3@example.com",+14155550106'))
      .toEqual({ phone: '+14155550105', email: 'di@example.com', tags: ['vip', 'hot'], additionalEmails: ['di2@example.com', 'di3@example.com'], additionalPhones: ['+14155550106'] })
    expect(read('First Name,Mobile Phone Number,Primary Associated Company\nCy,415-555-0104,Orr Inc')).toEqual({ firstName: 'Cy', phone: '415-555-0104', companyName: 'Orr Inc' })
    expect(read('Email Address,TAGS\ned@example.com,"""newsletter"",""vip"""')).toEqual({ email: 'ed@example.com', tags: ['newsletter', 'vip'] })
  })
  it('does not take one heading without latin letters for another', () => {
    expect(guessTargets(readCsv('Name,電話メモ,東京\nAna,x,y'), importTargets([{ ...field('東京', 'text'), key: 'field_1' }]))).toEqual(['name', null, 'custom.field_1'])
  })
  it('reads a file with no headings without losing the first person', () => {
    const sheet = readCsv('Ada Byron,ada@x.test\nBo Peep,bo@x.test')
    expect(sheet).toMatchObject({ headers: ['Column 1', 'Column 2'], rows: [['Ada Byron', 'ada@x.test'], ['Bo Peep', 'bo@x.test']] })
  })
  it('turns cells into the right kind of value', () => {
    const map = ['name', 'tags', 'dnd', 'type', 'custom.budget', 'custom.renewal', 'custom.plan', 'custom.paid', 'city']
    expect(toRow(['Ada', 'vip; new, old', 'yes', 'Customer', '$1,200.50', '3/4/2026', 'gold', 'no', ''], map, targets))
      .toEqual({ name: 'Ada', tags: ['vip', 'new, old'], dnd: { all: true }, type: 'customer', custom: { budget: 1200.5, renewal: '2026-03-04', plan: 'Gold', paid: false } })
  })
  it('reads dates and amounts however they were typed, and says what it could not read', () => {
    const lost: string[] = [], read = (id: string, v: string, dayFirst = false) => { const r = toRow([v], [id], targets, [dayFirst], (t, x) => lost.push(`${t.label}: ${x}`)) as any; return id.startsWith('custom.') ? r.custom?.[id.slice(7)] : r[id] }
    expect(['12/31/2026', '31/12/2026', '15.01.2027', '3.4.2027', '2027/1/5', 'March 3 2027', '3-Apr-27', '1/2/27 10:00'].map(v => read('custom.renewal', v)))
      .toEqual(['2026-12-31', '2026-12-31', '2027-01-15', '2027-04-03', '2027-01-05', '2027-03-03', '2027-04-03', '2027-01-02'])
    // The rest of the column decides what 3/4 means.
    expect(isDayFirst([['3/4/2026'], ['31/12/2026']], 0)).toBe(true)
    expect(isDayFirst([['3/4/2026'], ['12/31/2026'], ['2026-12-31']], 0)).toBe(false)
    expect(read('custom.renewal', '3/4/2026', true)).toBe('2026-04-03')
    expect(['5/6/49', '5 Jun 49'].map(v => read('dateOfBirth', v))).toEqual(['1949-05-06', '1949-06-05'])
    expect(['$1,200.50', '1.200,50 €', '2.5k', '-40', '1 500'].map(v => read('custom.budget', v))).toEqual([1200.5, 1200.5, 2500, -40, 1500])
    expect(lost).toEqual([])
    expect(['soon', 'Room 5', '31/31/2026', '2/30/2026', 'Mar 4'].map(v => read('custom.renewal', v)).concat(['N/A', 'TBD', '-', '3 to 5'].map(v => read('custom.budget', v)))).toEqual(Array(9).fill(undefined))
    expect(lost).toHaveLength(9)
    expect(lost[0]).toBe('Renewal: soon')
  })
  it('reads accents from files Excel saved the old way', () => {
    expect(decodeCsv(new Uint8Array(Buffer.from('José', 'latin1')).buffer)).toBe('José')
    expect(decodeCsv(new Uint8Array(Buffer.from('José Łukasz')).buffer)).toBe('José Łukasz')
    expect(decodeCsv(new Uint8Array(Buffer.from('\uFEFFJosé', 'utf16le')).buffer)).toBe('José')
  })
  it('writes the day someone was added as it was here, not in London', () => {
    const c = createContact({ name: 'Eve Late' }), at = (hour: number) => new Date(2026, 11, 24, hour, 30).getTime()
    for (const hour of [0, 23]) expect(toCsv([{ ...c, createdAt: at(hour) }], fields)).toContain('2026-12-24')
  })
  it('exports a file that imports back the same', () => {
    const c = createContact({ name: '=Ada Byron', email: 'ada@sheet.test', phone: phone(), additionalEmails: ['ada2@sheet.test', 'ada3@sheet.test'], companyName: 'Engines, "Ltd"', tags: ['vip', 'new'], custom: { budget: 1200, renewal: '2026-03-04', plan: 'Gold', paid: true } })
    const csv = toCsv([c], fields)
    // Excel must not run a name as a formula.
    expect(csv).toContain("'=Ada")
    const sheet = readCsv(csv)
    expect(toRow(sheet.rows[0], guessTargets(sheet, targets), targets)).toMatchObject({ firstName: '=Ada', lastName: 'Byron', email: 'ada@sheet.test', additionalEmails: ['ada2@sheet.test', 'ada3@sheet.test'], companyName: 'Engines, "Ltd"', tags: ['new', 'vip'], type: 'lead', custom: { budget: 1200, renewal: '2026-03-04', plan: 'Gold', paid: true } })
  })
})

describe('live updates', () => {
  it('refreshes company totals when someone joins or leaves a company', async () => {
    const seen: string[] = [], settle = () => new Promise(r => setTimeout(r, 80))
    await settle()
    const stop = onChanged(topics => { seen.push(...topics) })
    const co = createCompany({ name: 'Live Co' }), kim = createContact({ name: 'Kim Live' })
    await settle(); seen.length = 0
    updateContact(kim.id, { city: 'Reno' }); await settle()
    expect(seen).not.toContain('companies')
    updateContact(kim.id, { companyId: co.id }); await settle()
    expect(seen).toContain('companies')
    stop()
  })
  it('refreshes every screen that shows someone by name, and what goes when a record is deleted', async () => {
    const seen: string[] = [], settle = () => new Promise(r => setTimeout(r, 80)), stop = onChanged(topics => { seen.push(...topics) })
    const news = async (change: () => void) => { await settle(); seen.length = 0; change(); await settle(); return seen }
    const co = createCompany({ name: 'Topic Co' }), kim = createContact({ name: 'Kim Topic', companyId: co.id }), named = ['opportunities', 'tasks', 'appointments', 'approvals', 'workflow-runs']
    const deal = createOpportunity({ name: 'Topic deal', contactId: kim.id })
    expect(await news(() => { updateContact(kim.id, { firstName: 'Kimberly' }) })).toEqual(expect.arrayContaining(named))
    expect(await news(() => { updateContact(kim.id, { city: 'Reno' }) })).not.toContain('tasks')
    expect(await news(() => { updateCompany(co.id, { name: 'Topic & Co' }) })).toContain('opportunities')
    expect(await news(() => { deleteOpportunity(deal.id) })).toEqual(expect.arrayContaining(['tasks', 'notes', 'files']))
    expect(await news(() => { says('+14155550177', 'Wait, one more thing') })).toContain('approvals')
    expect(await news(() => { deleteContacts([kim.id]) })).toEqual(expect.arrayContaining([...named, 'messages', 'agents']))
    stop()
  })
  it('refreshes what the warning before deleting a tag counts', async () => {
    const seen: string[] = [], settle = () => new Promise(r => setTimeout(r, 80)), stop = onChanged(topics => { seen.push(...topics) })
    const news = async (change: () => void) => { await settle(); seen.length = 0; change(); await settle(); return seen.includes('tags') }
    let list = '', workflow = ''
    expect(await news(() => { list = saveSmartList({ name: 'Live list' }).id })).toBe(true)
    expect(await news(() => deleteSmartList(list))).toBe(true)
    expect(await news(() => { workflow = createWorkflow({ name: 'Live flow' }).id })).toBe(true)
    expect(await news(() => { saveWorkflow(workflow, { graph: { triggers: [], steps: [] } }) })).toBe(true)
    expect(await news(() => deleteWorkflow(workflow))).toBe(true)
    stop()
  })
})

describe('merging', () => {
  it('texts nobody because of a tag that came along, and keeps one run of each workflow', async () => {
    const vip = resolveTag('merge-vip'), hot = resolveTag('merge-hot')
    const tagged = flow([{ id: 't1', type: 'tag_added', config: { tagIds: [vip.id] } }], [text('Welcome to VIP')])
    const [follow, asks, goal, solo] = [[pause, text('Just checking in')], [text('May I?', { approve: true })], [{ id: 'goal_1', type: 'goal', config: { event: 'tag', tagIds: [hot.id], otherwise: 'wait' } }, text('Goal reached')], [pause, text('Only you')]].map(steps => flow([{ id: 't1', type: 'manual', config: {} }], steps))
    const keep = createContact({ name: 'Kim Runs', phone: phone() }), other = createContact({ name: 'Kim Runs', phone: phone() })
    addTag(other.id, hot.id); addTag(other.id, vip.id); await workflowsSettled()
    unpublish(tagged.id, false); publish(tagged.id)
    for (const c of [keep, other]) for (const w of [follow, asks]) enroll(w.id, { contactId: c.id })
    enroll(goal.id, { contactId: keep.id }); enroll(solo.id, { contactId: other.id })
    await workflowsSettled()
    const mine = () => listApprovals('pending').filter(a => [keep.id, other.id].includes(a.contactId!))
    expect(mine()).toHaveLength(2)

    expect(mergeContacts(keep.id, other.id).tags.map(t => t.name).sort()).toEqual(['merge-hot', 'merge-vip'])
    await workflowsSettled()
    expect(sentTo(keep)).toEqual(['Welcome to VIP']) // The one the other contact had got before.
    const going = (id: string) => runsOf(keep).filter(r => r.workflowId === id && r.status === 'waiting').length
    expect([follow, asks, goal, solo].map(w => going(w.id))).toEqual([1, 1, 1, 1])
    expect(runsOf(keep).find(r => r.status === 'removed')).toMatchObject({ reason: 'Merged with Kim Runs, who was already in it', resumeAt: null, waitFor: null, finishedAt: expect.any(Number) })
    expect(mine()).toHaveLength(1)
    // The goal was already reached by a tag that came along.
    tick(); await workflowsSettled()
    expect(sentTo(keep)).toEqual(['Welcome to VIP', 'Goal reached'])
    tick(Date.now() + DAY + 60_000); await workflowsSettled()
    for (const w of [tagged, follow, asks, goal, solo]) unpublish(w.id, true)
  })
  it('sends what waited for a yes to the kept contact, but never deletes them for the other one', async () => {
    const [keep, other] = [1, 2].map(() => createContact({ name: 'Yve Asked', phone: phone() }))
    const send = requestApproval({ tool: 'send_sms', args: { contactId: other.id, body: 'Shall we?' }, title: 'Text Yve', contactId: other.id })
    const remove = requestApproval({ tool: 'delete_record', args: { type: 'contact', id: other.id }, title: 'Delete Yve', contactId: other.id })
    // An agent that carries on once it has its answer.
    setSetting('ai_held:test', { contactId: other.id, prompt: `Contact ${other.id}` })
    mergeContacts(keep.id, other.id)
    expect((await approve(send.id)).status).toBe('approved')
    expect(sentTo(keep)).toEqual(['Shall we?'])
    expect(await approve(remove.id)).toMatchObject({ status: 'failed', result: 'Contact not found' })
    expect(findContact(keep.id)).not.toBeNull()
    expect(getSetting('ai_held:test')).toEqual({ contactId: keep.id, prompt: `Contact ${keep.id}` })
  })
  it.each(['appointment_booked', 'opportunity_created'])('keeps both runs when each is about its own thing: %s', async type => {
    const wf = flow([{ id: 't1', type: 'manual', config: {} }], [pause])
    const [keep, other] = [1, 2].map(() => createContact({ name: 'Ada Visits', phone: phone() }))
    for (const c of [keep, other]) enroll(wf.id, { contactId: c.id, opportunityId: createOpportunity({ contactId: c.id }).id }, { trigger: { type } })
    await workflowsSettled()
    mergeContacts(keep.id, other.id)
    expect(runsOf(keep).map(r => r.status)).toEqual(['waiting', 'waiting'])
    unpublish(wf.id, true)
  })
  const views = (c: { id: string }) => (['open', 'unread', 'needs_reply', 'snoozed', 'closed'] as ConversationViewName[]).filter(view => listConversations({ view }).some(v => v.contactId === c.id))
  const pair = () => [1, 2].map(() => { const c = createContact({ name: 'Cy Chat', phone: phone() }); return { ...c, chat: ensureConversation(c.id).id } })
  it('keeps an unanswered message in sight', () => {
    for (const hide of [{ status: 'closed' as const }, { snoozedUntil: Date.now() + 5 * DAY }]) for (const read of [false, true]) {
      const [keep, other] = pair()
      says(keep.phone!); updateConversation(keep.chat, hide)
      says(other.phone!, 'Please call me'); updateConversation(other.chat, { starred: true, ...(read && { unread: 0 }) })
      mergeContacts(keep.id, other.id)
      expect(views(keep)).toEqual(read && 'status' in hide ? ['open', 'needs_reply'] : ['open', 'unread', 'needs_reply'])
      expect(listConversations({ view: 'starred' }).some(v => v.contactId === keep.id)).toBe(true)
    }
  })
  it('leaves a closed one closed next to one that never had a message, and never closes a snoozed one', () => {
    const [keep, empty] = pair()
    says(keep.phone!); updateConversation(keep.chat, { status: 'closed' })
    mergeContacts(empty.id, keep.id)
    expect(views(empty)).toEqual(['closed'])
    const [closed, snoozed] = pair(), until = Date.now() + 5 * DAY
    says(closed.phone!); updateConversation(closed.chat, { status: 'closed' }); says(snoozed.phone!); updateConversation(snoozed.chat, { snoozedUntil: until })
    mergeContacts(closed.id, snoozed.id)
    expect(views(closed)).toEqual(['snoozed'])
    expect(listConversations({ view: 'snoozed' }).find(v => v.contactId === closed.id)!.snoozedUntil).toBe(until)
  })
  it('keeps AI off when either one had it off', () => {
    const make = (aiMode?: Contact['aiMode']) => createContact({ name: 'Al Mode', phone: phone(), aiMode })
    expect(mergeContacts(make().id, make('off').id).aiMode).toBe('off')
    expect(mergeContacts(make('off').id, make().id).aiMode).toBe('off')
    expect(mergeContacts(make().id, make().id).aiMode).toBe('suggest')
  })
  it('never lets a real person go with the sample data', () => {
    addSampleData()
    const maya = listContacts({ search: 'maya chen' }).rows[0], real = createContact({ name: 'Maya Chen', email: 'real@maya.test' })
    expect(maya.sample).toBe(true)
    expect(mergeContacts(maya.id, real.id).sample).toBe(false)
    removeSampleData()
    expect(findContact(maya.id)).toMatchObject({ email: maya.email, additionalEmails: ['real@maya.test'] })
  })
})

describe('correcting an address', () => {
  it('takes waiting and failed messages along, but not ones sent elsewhere on purpose', async () => {
    const [wrong, right, friend] = [phone(), phone(), phone()], c = createContact({ name: 'Moved Number', phone: wrong, email: 'typo@gone.test' })
    const later = await sendMessage({ contactId: c.id, channel: 'sms', body: 'later', scheduledAt: Date.now() + DAY })
    const forward = await sendMessage({ contactId: c.id, channel: 'sms', body: 'for a friend', to: friend, scheduledAt: Date.now() + DAY })
    const failed = await sendMessage({ contactId: c.id, channel: 'email', subject: 'x', body: 'x [fail]' })
    const sent = await sendMessage({ contactId: c.id, channel: 'sms', body: 'sent' })
    updateContact(c.id, { phone: right, email: 'fixed@here.test' })
    const to = (id: string) => db.select({ to: messages.toAddress }).from(messages).where(eq(messages.id, id)).get()!.to
    expect([later, forward, failed, sent].map(m => to(m.id))).toEqual([right, friend, 'fixed@here.test', wrong])
    expect(await retryMessage(failed.id)).toMatchObject({ toAddress: 'fixed@here.test' })
    // Still their number, only no longer the main one.
    const second = phone()
    updateContact(c.id, { phone: second, additionalPhones: [right] })
    expect(to(later.id)).toBe(right)
    updateContact(c.id, { additionalPhones: [] })
    expect([later, forward].map(m => to(m.id))).toEqual([second, friend])
  })
})

describe('searching', () => {
  const names = (q: string) => [listContacts({ search: q }).rows.map(c => c.name), search(q).filter(h => h.type === 'contact').map(h => h.title)]
  it('takes the words in any order, with or without accents, and leaves phones out of a search for words', () => {
    createContact({ name: 'Mike Search', email: 'mike1985@search.test', phone: phone() }); createContact({ name: 'Wrong Person', phone: '+14155551985' })
    createContact({ name: 'Jane Searcher', companyName: 'Acme Search' }); createContact({ name: 'Élodie Durand', email: 'ed@search.test' }); createContact({ name: 'José Muñoz', email: 'jm@search.test' })
    for (const [q, name] of [['mike1985', 'Mike Search'], ['jane acme', 'Jane Searcher'], ['searcher jane', 'Jane Searcher'], ['jane  searcher', 'Jane Searcher'], ['Élodie', 'Élodie Durand'], ['ELODIE', 'Élodie Durand'], ['jose munoz', 'José Muñoz'], ['José', 'José Muñoz'], ['(415) 555-1985', 'Wrong Person'], ['5551985', 'Wrong Person']])
      expect([q, ...names(q)]).toEqual([q, [name], [name]])
    expect(search('acme search').some(h => h.type === 'company')).toBe(true)
    // The same in the inbox, on the board and among companies.
    const jose = listContacts({ search: 'jose munoz' }).rows[0], from = createContact({ name: 'Renée Chat', phone: phone() }), deal = createOpportunity({ name: 'Kitchen', contactId: jose.id }), co = createCompany({ name: 'Café Búho' })
    says(from.phone!)
    expect(listConversations({ search: 'chat renee' }).map(v => v.contactId)).toEqual([from.id])
    expect(listOpportunities({ search: 'munoz kitchen' }).map(o => o.id)).toEqual([deal.id])
    expect(listCompanies({ search: 'buho cafe' }).map(c => c.id)).toEqual([co.id])
  })
})

describe('filters', () => {
  const at = (d: number, h = 0, m = 3) => new Date(2026, m - 1, d, h).getTime()
  const day = (d: number, m = 3) => `2026-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  const fits = (actual: unknown, op: Operator, value: unknown, now: number, field = 'contact.renewal') => matchesCondition({ contact: { [field.split('.')[1]]: actual } }, { field, op, value }, now)
  it('reads a saved day as that day here, and counts today', () => {
    const test = (op: Operator, value: unknown, now: number, from: (d: number) => unknown = day) => [8, 9, 10, 11, 12, 17, 18].filter(d => fits(from(d), op, value, now))
    expect(test('before', at(10), at(10, 10))).toEqual([8, 9])
    expect(test('after', at(10), at(10, 10))).toEqual([11, 12, 17, 18])
    // The same for a day kept as a time at midnight, like Expected close.
    for (const from of [day, (d: number) => at(d)]) {
      expect(test('in_next_days', 7, at(10, 10), from)).toEqual([10, 11, 12, 17])
      expect(test('in_next_days', 1, at(10, 18), from)).toEqual([10, 11])
      expect(test('in_last_days', 1, at(10, 18), from)).toEqual([9, 10])
      expect(test('not_in_last_days', 1, at(10, 18), from)).toEqual([8])
    }
    // The clocks change on March 8 in the US and on March 29 in Europe.
    expect(fits(day(30), 'in_next_days', 2, at(28, 0.5))).toBe(true)
    expect(fits(day(7), 'in_last_days', 2, at(9))).toBe(true)
  })
  it('goes by the day for Expected close, also when it was saved with a time', () => {
    const closes = (op: Operator, value: unknown) => matchesCondition({ opportunity: { expected_close_at: at(10, 9) } }, { field: 'opportunity.expected_close_at', op, value }, at(10, 10))
    expect([closes('in_next_days', 7), closes('in_last_days', 1), closes('after', at(10)), closes('before', at(11))]).toEqual([true, true, false, true])
  })
  it('still goes by the minute for things that happened at a time', () => {
    const now = at(10, 18)
    expect([fits(now - DAY + 1000, 'in_last_days', 1, now), fits(now - DAY - 1000, 'in_last_days', 1, now), fits(now - 1000, 'in_next_days', 1, now)]).toEqual([true, false, false])
  })
  it('matches birthdays on month and day', () => {
    const born = (date: string, op: Operator, value: unknown, now: number) => fits(date, op, value, now, 'contact.date_of_birth')
    expect(['1985-03-09', '1985-03-10', '1985-03-17', '1985-03-18'].map(d => born(d, 'in_next_days', 7, at(10, 10)))).toEqual([false, true, true, false])
    expect([born('1990-01-02', 'in_next_days', 7, at(28, 9, 12)), born('1990-12-30', 'in_last_days', 7, at(2, 9, 1)), born('1990-12-30', 'not_in_last_days', 7, at(2, 9, 1))]).toEqual([true, true, false])
    expect(born('1992-02-29', 'in_next_days', 1, at(28, 9, 2))).toBe(true)
    expect([born('1985-03-09', 'before', at(1), at(10)), born('1985-03-09', 'after', at(1), at(10))]).toEqual([true, false])
    const c = createContact({ name: 'Cake Day', email: 'cake@filter.test', dateOfBirth: `1985-${new Date().toLocaleDateString('en-CA').slice(5)}` })
    expect(listContacts({ filters: where('contact.date_of_birth', 'in_next_days', 7) }).ids).toContain(c.id)
  })
  it('finds a phone number however it is typed', () => {
    const c = createContact({ name: 'Phone Filter', phone: '+14155550198' }), uk = createContact({ name: 'London', phone: '+442079460000' })
    const co = createCompany({ name: 'Phone Co', phone: '(415) 555-0198' })
    const has = (who: { id: string }, op: Operator, value: string) => listContacts({ filters: where('contact.phone', op, value) }).ids.includes(who.id)
    for (const v of ['4155550198', '415-555-0198', '(415) 555-0198', '+14155550198', '1 415 555 0198']) {
      expect([v, has(c, 'is', v), has(c, 'is_not', v), has(uk, 'is_not', v)]).toEqual([v, true, false, true])
      expect(matchesCondition({ company: { phone: co.phone } }, { field: 'company.phone', op: 'is', value: v })).toBe(true)
    }
    for (const v of ['415', '(415)', '+1415', '+1']) expect([v, has(c, 'starts_with', v), has(uk, 'starts_with', v)]).toEqual([v, true, false])
    expect([has(c, 'contains', '5550198'), has(c, 'contains', '555-01'), has(uk, 'is', '+44 20 7946 0000'), has(uk, 'is', '020 7946 0000')]).toEqual([true, true, true, true])
    // A phone field of your own keeps what was typed.
    expect((['is', 'contains', 'starts_with', 'is_not'] as const).map(op => matchesCondition({ contact: { work: '415 555 9999' } }, { field: 'contact.work', op, value: '(415) 555-9999' }))).toEqual([true, true, true, false])
    // Nothing to look for finds nobody, not everybody.
    expect((['is', 'contains', 'starts_with', 'is_not'] as const).map(op => has(c, op, 'abc'))).toEqual([false, false, false, true])
  })
})

describe('deleting', () => {
  it('looks everything up through an index, so many people go in a moment', () => {
    const tables = sqlite.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]
    const slow = tables.flatMap(({ name }) => (sqlite.prepare(`pragma foreign_key_list(${name})`).all() as { table: string; from: string }[])
      .filter(k => ['contacts', 'conversations', 'messages', 'opportunities', 'appointments', 'ai_runs'].includes(k.table))
      .filter(k => !/USING.* INDEX/.test((sqlite.prepare(`explain query plan select rowid from ${name} where ${k.from} = 'x'`).get() as { detail: string }).detail)).map(k => `${name}.${k.from}`))
    expect(slow).toEqual([])
    const people = Array.from({ length: 200 }, (_, i) => createContact({ name: `Gone ${i}`, phone: `+1628${3000000 + i}` }))
    for (const p of people) says(p.phone!)
    deleteContacts(people.map(p => p.id))
    expect(listContacts({ search: 'Gone' }).total).toBe(0)
  })
})
