import { describe, expect, it } from 'vitest'
import { importTargets, readCsv } from '../web/src/features/contacts/csv'
import { asRecord, leadTargets, planColumns, toLeads } from '../web/src/features/workflows/lead-csv'
import type { Sending } from '../shared/types'
import type { WorkflowSummary } from '../shared/views'
import { ANY_TIME, OFFICE_HOURS } from '../shared/campaigns'
import { NEEDS, type NeedState, type NeedStates } from '../shared/needs'
import { newTrigger } from '../shared/workflows'
import { WORKFLOW_TEMPLATES } from '../shared/workflow-templates'
import { NO_NAMES } from '../web/src/features/workflows/describe'
import { aboutDays, clock, daysText, fillLocally, firstOf, firstOpening, hints, isAnyTime, leader, leftToFill, openDays, percent, rotate, spamWords, toBlock, varKey, windowsText, withFallback, wordCount } from '../web/src/features/workflows/email-text'
import { changeLines, dueText } from '../web/src/features/workflows/make-live'
import { unsureIn } from '../web/src/features/workflows/people-data'
import { evenSplit, splitFor } from '../web/src/features/workflows/split'
import { missingFor, notYet } from '../web/src/features/workflows/needs'
import { isList, lineOf, nextText, progress, stateOf } from '../web/src/features/workflows/state'
import { cutTags, tagName } from '../web/src/features/workflows/tag-marks'

const at = (text: string) => new Date(text).getTime()
const hours = (more: Partial<Sending> = {}, w: Partial<Sending['windows'][number]> = {}) => ({ windows: [{ ...OFFICE_HOURS[0], ...w }], timezone: 'America/New_York', startDate: null, endDate: null, ...more })

describe('when emails go out', () => {
  it('finds the first moment, in the time zone of the automation', () => {
    // Thursday, 1 PM in New York.
    const thursday = at('2026-12-24T18:00:00Z')
    expect(firstOpening(hours(), thursday)).toBe(thursday)
    // Friday after hours, so Monday morning.
    expect(firstOpening(hours(), at('2026-12-25T23:00:00Z'))).toBe(at('2026-12-28T14:00:00Z'))
    expect(firstOpening(hours({ startDate: '2027-01-06' }), thursday)).toBe(at('2027-01-06T14:00:00Z'))
    expect(firstOpening(hours({ endDate: '2026-12-23' }), thursday)).toBeNull()
    expect(firstOpening(hours({}, { days: [] }), thursday)).toBeNull()
    expect(firstOpening(hours({}, { start: '17:00', end: '09:00' }), thursday)).toBeNull()
  })
  it('takes the window that opens first, and one that is open right now', () => {
    const windows: Sending['windows'] = [{ days: ['thu', 'fri'], start: '14:00', end: '16:00' }, { days: ['fri'], start: '08:00', end: '09:00' }, { days: ['thu'], start: '09:00', end: '11:00' }]
    expect(firstOpening(hours({ windows }), at('2026-12-24T17:00:00Z'))).toBe(at('2026-12-24T19:00:00Z'))
    expect(firstOpening(hours({ windows }), at('2026-12-24T19:30:00Z'))).toBe(at('2026-12-24T19:30:00Z'))
    expect(firstOpening(hours({ windows }), at('2026-12-24T22:00:00Z'))).toBe(at('2026-12-25T13:00:00Z'))
  })
  it('keeps the clock time over a change to summer time', () => {
    expect(firstOpening(hours({}, { days: ['sun'] }), at('2026-03-07T12:00:00Z'))).toBe(at('2026-03-08T13:00:00Z'))
  })
  it('says several windows in one line', () => {
    expect([windowsText(ANY_TIME), windowsText(OFFICE_HOURS), windowsText([])]).toEqual(['Any time', 'Monday to Friday, 9 AM to 5 PM', 'Never, no day is picked'])
    expect(windowsText([{ days: ['mon', 'tue'], start: '14:00', end: '16:00' }, { days: ['tue', 'mon'], start: '09:00', end: '11:00' }, { days: ['fri'], start: '09:00', end: '12:30' }])).toBe('Monday and Tuesday, 9 AM to 11 AM and 2 PM to 4 PM. Friday, 9 AM to 12:30 PM')
    expect([isAnyTime(ANY_TIME), isAnyTime(OFFICE_HOURS)]).toEqual([true, false])
    expect(openDays([{ days: ['fri', 'mon'], start: '09:00', end: '10:00' }, { days: ['sun'], start: '10:00', end: '09:00' }])).toEqual(['mon', 'fri'])
  })
  it('says it in words', () => {
    expect(daysText(['mon', 'tue', 'wed', 'thu', 'fri'])).toBe('Monday to Friday')
    expect(daysText(['fri', 'mon', 'wed'])).toBe('Monday, Wednesday and Friday')
    expect(daysText(['sat', 'sun'])).toBe('Saturday and Sunday')
    expect(daysText([])).toBe('no days')
    expect([clock('09:00'), clock('12:30'), clock('00:15'), clock('24:00')]).toEqual(['9 AM', '12:30 PM', '12:15 AM', 'midnight'])
  })
  it('says roughly how long something takes', () => {
    expect([1, 9, 30, 90].map(aboutDays)).toEqual(['one day', 'about 9 days', 'about 4 weeks', 'about 3 months'])
  })
  it('says how far off the next email is', () => {
    expect(nextText(null)).toBeNull()
    expect(nextText(Date.now() - 5)).toBe('Next email in a moment')
    expect(nextText(Date.now() + 3 * 86_400_000)).toMatch(/^Next email [A-Z][a-z]{2} \d/)
  })
})

describe('where an automation stands', () => {
  const w = (more: object = {}) => ({ status: 'published', versionId: 'v', launchedAt: 1, finishedAt: null, practice: false, pausedReason: null, holdUp: null, nextSendAt: null, lastRunAt: null, draft: { triggers: [], steps: [] }, settings: { sending: null }, people: { total: 412, waiting: 126, going: 96, over: 190 }, ...more }) as unknown as WorkflowSummary
  const line = (more: object = {}) => { const { who, now } = lineOf(w(more), NO_NAMES); return [who, now] }
  it('tells one that was turned off from one that never ran', () => {
    expect([w(), w({ status: 'paused' }), w({ status: 'draft' }), w({ status: 'draft', versionId: null, launchedAt: null })].map(stateOf)).toEqual(['on', 'paused', 'off', 'draft'])
  })
  it('says who gets into it and what it is doing', () => {
    const triggers = [newTrigger('contact_created')], schedule = [{ ...newTrigger('schedule'), config: { schedule: { every: 'day', time: '09:00' } } }]
    expect(line({ nextSendAt: Date.now() })).toEqual(['A list of 412 people', 'Next email in a moment'])
    expect(line({ holdUp: { text: '84 people wait for a@acme.example' } })).toEqual(['A list of 412 people', '84 people wait for a@acme.example'])
    // Texts still go out from one that is off, so it says for whom.
    expect([line({ status: 'draft', people: { total: 9, waiting: 0, going: 2 } })[1], line({ status: 'draft', people: { total: 9, waiting: 0, going: 0 } })[1]]).toEqual(['Off, 2 people still in it', 'Off'])
    expect(line({ status: 'paused', pausedReason: 'Too many emails bounced' })[1]).toBe('Paused: Too many emails bounced')
    expect(line({ finishedAt: 1, holdUp: { text: 'x' } })[1]).toBe('Finished, everyone is through')
    expect(line({ status: 'draft', versionId: null, launchedAt: null, people: { total: 0, waiting: 0 } })).toEqual(['Nobody in it yet', 'Draft'])
    expect(line({ draft: { triggers, steps: [] }, lastRunAt: Date.now() - 2 * 3_600_000 })).toEqual(['When a contact is added', 'Ran 2 hours ago'])
    expect(line({ draft: { triggers: [...triggers, newTrigger('note_added')], steps: [] }, settings: { sending: {} }, people: { total: 412, waiting: 0, added: 120 } })[0]).toBe('When a contact is added, or when a note is added to a contact, and a list of 120 people')
    expect(line({ draft: { triggers, steps: [] }, people: { total: 9, waiting: 0, added: 1 } })[0]).toBe('When a contact is added, and 1 person you added')
    expect(line({ draft: { triggers: schedule, steps: [] } })[0]).toBe('Every day at 9:00 AM')
  })
  it('says what does not really happen yet when it is turned on, also with practice mode on', () => {
    const states = (on: string[]) => Object.fromEntries(Object.keys(NEEDS).map(k => [k, (on.includes(k) ? 'on' : 'off') as NeedState])) as NeedStates
    const said = (types: string[], on: string[] | undefined, practice: boolean, more = {}) => notYet(missingFor({ triggers: [], steps: types.map((type, i) => ({ id: `s${i}`, type, config: {}, ...more })) }, on && states(on)), practice)?.said ?? null
    const all = ['send_sms', 'send_email', 'ai_write'], everything = ['phone', 'us_texts', 'google', 'ai']
    expect([said(all, everything, true), said(['wait'], [], true), said(all, undefined, true), said(all, [], false, { disabled: true })]).toEqual([null, null, null, null])
    expect(said(['send_sms'], ['google'], true)).toBe('Practice mode is on, so texts are only played. For real: Texts need Twilio.')
    expect(said(['send_sms', 'send_email', 'send_sms'], [], false)).toBe('Texts need Twilio. Email needs Google. Until then people wait at that step, and go on by themselves.')
    // An AI step waits for an AI, whatever the mode.
    expect(said(all, ['google'], true)).toBe('This needs AI. Until then people wait at that step, and go on by themselves. Practice mode is on, so texts are only played. For real: Texts need Twilio.')
    expect(said(['send_sms', 'send_email'], [], true)).toBe('Practice mode is on, so texts and emails are only played. For real: Texts need Twilio. Email needs Google.')
    // With a number of your own a text goes out for real, whatever practice mode says.
    expect(said(['send_sms'], ['phone'], true)).toBe(said(['send_sms'], ['phone'], false))
    // The button connects what holds it up, and not what would only count for real.
    expect(notYet(['texts', 'ai'], true)!.first).toBe('ai')
    // A number alone lets no text through to the US.
    expect(said(['send_sms'], ['phone'], false)).toBe('Texts to US phones need your registration. Until then they skip those.')
  })
  it('counts everyone who is not waiting any more', () => {
    expect(Math.round(progress(w()) * 100)).toBe(69)
    expect(progress(w({ people: { total: 0, waiting: 0 } }))).toBe(0)
    expect([isList(w()), isList(w({ draft: { triggers: [newTrigger('contact_created')], steps: [] } }))]).toEqual([true, false])
  })
  it('says what a change does to the people in the middle', () => {
    expect(changeLines({ gone: [{ stepId: 'a', name: 'Wait 3 days', people: 64, next: 'Email 2' }, { stepId: 'b', name: 'Email 4', people: 1, next: null }, { stepId: 'c', name: 'Email 5', people: 0, next: null }], past: [{ stepId: 'd', name: 'Send text', people: 12 }, { stepId: 'e', name: 'Email 2', people: 3 }, { stepId: 'f', name: 'Call task', people: 3 }] })).toEqual([
      '64 people stand at "Wait 3 days", which you deleted. They go on to Email 2.', '1 person stands at "Email 4", which you deleted. That person goes on to the end.', '12 people are past "Send text" already and do not get it.', '3 people are past "Email 2" and "Call task" already and do not get them.'])
    expect([dueText({ texts: 12, tasks: 1, other: 0 }), dueText({ texts: 1, tasks: 2, other: 3 }), dueText({ texts: 0, tasks: 0, other: 0 })]).toEqual(['12 texts and 1 task', '1 text, 2 tasks and 3 other steps', null])
  })
})

describe('sharing people over mailboxes', () => {
  const sum = (s: Record<string, number>) => Object.values(s).reduce((n, x) => n + x, 0)
  it('always adds up to 100, in whole numbers', () => {
    expect(evenSplit(['a', 'b', 'c'])).toEqual({ a: 34, b: 33, c: 33 })
    for (let n = 1; n < 40; n++) { const ids = Array.from({ length: n }, (_, i) => `m${i}`), s = evenSplit(ids); expect(sum(s)).toBe(100); expect(sum(splitFor([...ids, 'new'], s))).toBe(100); if (n > 1) expect(sum(splitFor(ids.slice(1), s))).toBe(100) }
  })
  it('keeps the proportions when one comes or goes', () => {
    expect(splitFor(['a', 'b'], { a: 50, b: 25, c: 25 })).toEqual({ a: 67, b: 33 })
    expect(splitFor(['a', 'b', 'c'], { a: 75, b: 25 })).toEqual({ a: 50, b: 17, c: 33 })
    expect(splitFor(['x', 'y'], { a: 100 })).toEqual({ x: 50, y: 50 })
  })
})

describe('numbers', () => {
  it('never turns nothing into 0%', () => {
    expect(percent(0, 0)).toBeNull()
    expect([percent(0, 40), percent(3, 49), percent(17, 40), percent(1, 3000)]).toEqual(['0%', '6.1%', '43%', '0%'])
  })
  it('only calls a wording ahead when it is not chance', () => {
    const v = (variantId: string, contacted: number, replied: number) => ({ variantId, contacted, replied })
    expect(leader([v('a', 500, 45), v('b', 500, 20)])).toBe('a')
    expect(leader([v('a', 500, 30), v('b', 500, 25)])).toBeNull()
    // Twice as many answers, from far too few people.
    expect(leader([v('a', 20, 4), v('b', 20, 2)])).toBeNull()
    // It has to beat every other one, not only the worst.
    expect(leader([v('a', 500, 45), v('b', 500, 42), v('c', 500, 5)])).toBeNull()
    expect(leader([v('a', 500, 45)])).toBeNull()
    expect(leader([v('a', 500, 0), v('b', 500, 0)])).toBeNull()
  })
})

describe('writing', () => {
  it('fills an email for someone who is not in the CRM yet', () => {
    const record = { contact: { first_name: 'Dana', company_name: '' }, lead: { company_size: '11-50' } }
    expect(fillLocally('{{RANDOM | Hi | Hello}} {{contact.first_name | there}}, {{lead.companySize}} at {{contact.company_name}}', record)).toEqual({ text: 'Hi Dana, 11-50 at ', blank: ['contact.company_name'] })
    // The names Instantly uses.
    expect(fillLocally('{{firstName}} / {{companyName | you}} / {{company_size}}', record)).toEqual({ text: 'Dana / you / 11-50', blank: [] })
  })
  it('gives a blank tag a word, and leaves one that has a word alone', () => {
    expect(withFallback('{{contact.first_name}} {{ contact.first_name | you }} {{contact.last_name}}', 'contact.first_name', 'there')).toBe('{{contact.first_name | there}} {{ contact.first_name | you }} {{contact.last_name}}')
    expect(withFallback('{{a.b}}', 'a.b', '}} {{x | y')).toBe('{{a.b | x  y}}')
  })
  it('builds text that rotates, whatever is typed', () => {
    expect(rotate(['Hi', ' Hello ', ''])).toBe('{{RANDOM | Hi | Hello}}')
    expect(rotate(['a | b }}', 'Hi {{contact.first_name | there}}'])).toBe('{{RANDOM | a b | Hi {{contact.first_name | there}}}}')
    expect(firstOf('{{RANDOM | Hi {{contact.first_name | there}} | Hello}}!')).toBe('Hi {{contact.first_name | there}}!')
  })
  it('warns about what matters and stays quiet otherwise', () => {
    expect(hints({ subject: 'Question about your front desk', html: '<p>Hi Dana,</p><p>Feel free to say no.</p>' }, true)).toEqual([])
    expect(spamWords('Act now: free trial. Feel free')).toEqual(['act now', 'free trial'])
    expect(hints({ subject: '', html: `<p>${'word '.repeat(160)}</p>` }, true).map(h => h.id)).toEqual(['long'])
    expect(hints({ subject: 'x', html: '<a href="https://a.co">a</a><a href="https://b.co">b</a>' }, true).map(h => h.id)).toEqual(['links'])
    expect(wordCount('<p>Hi {{contact.first_name | dear old friend}},</p><p>two words</p>')).toBe(4)
  })
  it('points out what a ready-made email leaves to fill in', () => {
    const v = { subject: 'Hi [name of the thing]', html: '<p>[a] and [what you do]</p>' }
    expect(leftToFill(v)).toEqual(['[name of the thing]', '[what you do]'])
    expect(hints(v, true)[0]).toMatchObject({ id: 'left', warn: true })
  })
  it('shows a tag by its name and leaves the text alone', () => {
    const nameOf = (path: string) => ({ 'contact.first_name': 'First name' })[path] ?? path
    expect(cutTags('Hi {{contact.first_name | there}}, {{RANDOM | a | {{contact.first_name}} }}!')).toEqual(['Hi ', '{{contact.first_name | there}}', ', ', '{{RANDOM | a | {{contact.first_name}} }}', '!'])
    expect([tagName('{{contact.first_name | there}}', nameOf), tagName('{{ RANDOM | Hi | Hello {{contact.first_name | x}} }}', nameOf)]).toEqual(['First name', 'Hi / Hello First name'])
    expect(cutTags('no tags')).toEqual(['no tags'])
  })
})

describe('lead files', () => {
  const targets = leadTargets([]), plan = (csv: string) => { const sheet = readCsv(csv); return { sheet, plan: planColumns(sheet, targets) } }
  it('matches an Apollo export by itself', () => {
    const { sheet, plan: p } = plan('First Name,Last Name,Title,Company,Company Name for Emails,Email,Email Status,Work Direct Phone,Corporate Phone,# Employees,Person Linkedin Url,Website,City,Secondary Email,Tertiary Email\nDana,Whitfield,Owner,"Brightside Dental, LLC",Brightside,dana@b.test,Verified,(415) 555-0101,(415) 555-0100,12,https://li/dana,b.co,Portland,,')
    expect(p).toEqual(['firstName', 'lastName', 'jobTitle', 'lead.company', 'companyName', 'email', 'lead.email_status', 'phone', 'additionalPhones', 'lead.employees', 'lead.person_linkedin_url', 'website', 'city', null, null])
    expect(toLeads(sheet, p, targets)[0]).toMatchObject({ firstName: 'Dana', companyName: 'Brightside', email: 'dana@b.test', vars: { company: 'Brightside Dental, LLC', email_status: 'Verified', employees: '12' } })
  })
  it('matches A-Leads and Instantly exports', () => {
    expect(plan('Full Name,Job Title,Business Email,Company Name,Company Domain,Company Size\nDana W,Owner,dana@b.test,B,b.co,11-50').plan).toEqual(['name', 'jobTitle', 'email', 'companyName', 'website', 'lead.company_size'])
    expect(plan('email,firstName,lastName,companyName,personalization,status\ndana@b.test,Dana,W,B,Loved your talk,Completed').plan).toEqual(['email', 'firstName', 'lastName', 'companyName', 'lead.personalization', 'lead.status'])
  })
  it('finds the addresses without a heading, and never writes two columns to one place', () => {
    const { plan: p } = plan('Contact Info,Notes,Notes\ndana@b.test,a,b\nsam@b.test,c,d')
    expect(p).toEqual(['email', 'lead.notes', 'lead.notes_2'])
    expect(new Set(p).size).toBe(3)
  })
  it('does not take a column for the type or the tags of a contact', () => {
    expect(plan('Email,Type,Lists,Tags\na@b.test,Company,Q1,hot').plan).toEqual(['email', 'lead.type', 'lead.lists', 'lead.tags'])
    expect(importTargets([]).some(t => t.id === 'tags')).toBe(true)
  })
  it('reads a full name for the preview of the first email', () => {
    const { sheet, plan: p } = plan('Name,Email,Ice Breaker\nDana van Dyke,dana@b.test,Hi')
    expect(asRecord(toLeads(sheet, p, targets)[0])).toMatchObject({ contact: { first_name: 'Dana', last_name: 'van Dyke', email: 'dana@b.test' }, lead: { ice_breaker: 'Hi' } })
    expect([varKey('# Employees'), varKey('companySize'), varKey('  '), varKey('Año')]).toEqual(['employees', 'company_size', 'column', 'a_o'])
  })
})

describe('what a file says about its addresses', () => {
  const read = (csv: string) => { const sheet = readCsv(csv), targets = leadTargets([]); return toLeads(sheet, planColumns(sheet, targets), targets) }
  it('goes along with each person, whatever the platform calls it', () => {
    expect(read('Email,Email Status\na@b.test,Verified\nb@b.test,Catch-all\nc@b.test,Invalid\nd@b.test,').map(r => r.emailStatus)).toEqual(['valid', 'catch_all', 'invalid', undefined])
    expect(read('Email,Status\na@b.test,Completed')[0].emailStatus).toBeUndefined()
  })
  it('asks once about the ones nobody could check', () => {
    expect(unsureIn(read('Email,Email Status\na@b.test,Verified\nb@b.test,Catch-all\nc@b.test,Unknown\nd@b.test,Catch-all'))).toEqual([{ status: 'catch_all', count: 2 }, { status: 'unknown', count: 1 }])
    expect(unsureIn(read('Email\na@b.test'))).toEqual([])
  })
})

describe('a list of who never to write to', () => {
  const read = (text: string) => { const { headers, rows } = readCsv(text); return toBlock([headers, ...rows]) }
  it('takes the addresses, and never the companies that stand next to them', () => {
    expect(read('Name,Email,Website\nMaya,Maya@One.example,https://www.one.example/a\nSam,sam@two.example,two.example\nLee,,three.example\nMaya,maya@one.example,')).toEqual(['maya@one.example', 'sam@two.example'])
    expect(read('maya@one.example;Maya\nfour.example;A whole company')).toEqual(['maya@one.example', 'four.example'])
  })
  it('takes domains when that is what the list holds, however they are written', () => {
    expect(read('https://www.one.example/\ntwo.example\n@three.example\nwww.four.co.example\nnot a domain\n12.5')).toEqual(['one.example', 'two.example', 'three.example', 'four.co.example'])
    expect(read('Company,Domain\nOne,one.example\nTwo,sub.two.example')).toEqual(['one.example', 'sub.two.example'])
    expect(read('a,b\n1,2')).toEqual([])
    expect(toBlock([])).toEqual([])
  })
})

// The whole server loads for these, which takes a while on a busy computer.
describe('answers to email campaigns in the inbox', { timeout: 60_000 }, () => {
  it('finds them, with the automation and the label', async () => {
    const { db, workflowPeople } = await import('../server/db/index.ts'), { createContact } = await import('../server/services/contacts.ts'), { createWorkflow } = await import('../server/workflows/store.ts')
    const { getConversation, listConversations } = await import('../server/services/conversations.ts'), { receiveMessage } = await import('../server/services/messages.ts')
    const people = ['dana', 'sam', 'lee'].map(name => createContact({ firstName: name, email: `${name}@one.example` })), [dana, sam, lee] = people
    const list = createWorkflow({ name: 'Dentists', list: true }), welcome = createWorkflow({ name: 'Welcome' })
    const row = (workflowId: string, contactId: string, more = {}) => db.insert(workflowPeople).values({ workflowId, contactId, ...more }).returning().get()
    const mine = row(list.id, dana.id, { lastAnswerAt: Date.now(), interest: 'interested' }); row(list.id, sam.id); row(welcome.id, lee.id, { lastAnswerAt: Date.now() })
    people.forEach((p, i) => receiveMessage({ channel: 'email', from: p.email!, body: 'Tell me more', provider: 'practice', providerId: `${i}` }))
    expect(listConversations({}).length).toBe(3)
    const found = listConversations({ channel: 'campaign' })
    expect(found.map(x => [x.contact.firstName, x.campaign])).toEqual([['dana', { id: list.id, name: 'Dentists', personId: mine.id, interest: 'interested' }]])
    expect(getConversation(found[0].id).campaign?.interest).toBe('interested')
    expect(listConversations({}).filter(x => x.campaign).length).toBe(1)
  })
  it('holds back an email that still leaves something to fill in, and says which automation wrote one', async () => {
    const { runAs } = await import('../server/lib/bus.ts'), { createContact } = await import('../server/services/contacts.ts'), { createWorkflow } = await import('../server/workflows/store.ts'), { checkWorkflow } = await import('../server/workflows/check.ts')
    const { addPeople } = await import('../server/workflows/people.ts'), { listMessages } = await import('../server/services/conversations.ts'), { receiveMessage, sendMessage } = await import('../server/services/messages.ts'), { db, workflowRuns, workflowVersions } = await import('../server/db/index.ts')
    const { graph, settings } = WORKFLOW_TEMPLATES.find(t => t.key === 'cold_email')!, w = createWorkflow({ name: 'Dentists', list: true, graph, settings }), [ana, ben] = ['ana', 'ben'].map(name => createContact({ firstName: name, email: `${name}@two.example` }))
    await addPeople(w.id, { contactIds: [ana.id, ben.id] })
    // Nothing leaves the CRM with "[who you help]" still in it. Trying it out is fine.
    expect(checkWorkflow(w.id).problems.map(p => p.message)).toContain('Email 1 still says [something specific about them]')
    expect(checkWorkflow(w.id, true)).toMatchObject({ problems: [], people: 2 })
    const { id: versionId } = db.insert(workflowVersions).values({ workflowId: w.id, version: 1, graph: w.draft, settings: w.settings }).returning().get()
    const run = db.insert(workflowRuns).values({ workflowId: w.id, versionId, contactId: ana.id, trigger: { type: 'manual', label: 'Added by hand' } }).returning().get()
    const sent = await runAs({ actor: 'workflow', runId: run.id, depth: 0 }, () => sendMessage({ contactId: ana.id, channel: 'email', subject: 'Hi', body: 'Hi', practice: true, origin: { workflowId: w.id } }))
    expect(sent.sentBy).toEqual({ name: 'Dentists', link: `/workflows/${w.id}?tab=people&run=${run.id}` })
    receiveMessage({ channel: 'email', from: ana.email!, body: 'Tell me more', provider: 'practice', providerId: 'later' })
    expect(listMessages({ contactId: ana.id }).at(-1)!.sentBy).toBeUndefined()
  })
})
