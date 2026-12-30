import fs from 'node:fs'
import path from 'node:path'
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core'
import { getTableName, is } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { ABOUT_DEALS, RULES, STAYS } from '../server/db/eyes.ts'
import * as schema from '../server/db/index.ts'
import { TRIGGERS } from '../shared/workflows.ts'

/**
 * What is deleted stays in its table for 30 days. Nobody has to think of that: `sqlite.prepare` puts every question through db/eyes.ts, which leaves it out.
 * There are a few ways around that, and each is wanted somewhere. All of them are listed here with the reason, so a new one cannot come in without a word.
 *
 * Added a line that is found here? Ask what should happen with somebody who was deleted and may be back tomorrow. If they should be left out, write the
 * question the usual way. If they count, put the number up and say why.
 */
const ROOT = path.join(import.meta.dirname, '../server')
const files = fs.readdirSync(ROOT, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts')).map(f => ({ at: f.replaceAll('\\', '/'), text: fs.readFileSync(path.join(ROOT, f), 'utf8') }))
const NAMES = Object.keys(RULES).filter(t => STAYS[t]).join('|')
/** How often it is in each file, comments left out. */
const found = (pattern: RegExp, skip: string[] = []) => Object.fromEntries(files.filter(f => !skip.includes(f.at)).map(f => [f.at, f.text.split('\n').filter(l => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n').match(pattern)?.length ?? 0] as const).filter(([, n]) => n).sort())
const numbers = (list: Record<string, [number, string]>) => Object.fromEntries(Object.entries(list).map(([at, [n]]) => [at, n]).sort())

/** `withDeleted(...)`: questions that also find what is deleted. */
const WITH: Record<string, [n: number, why: string]> = {
  'ai/agents.ts': [3, 'What an agent wrote and cost stays counted, for its card, its report and its monthly limit'],
  'ai/approvals.ts': [1, 'What came of a yes is noted with the run that asked'],
  'ai/client.ts': [2, 'What was spent was spent, whoever it was about'],
  'ai/companies.ts': [1, 'The same for each AI company'],
  'ai/loop.ts': [1, 'The last step of an agent is added to the ones before, and does not take their place'],
  'db/sample.ts': [2, 'Made-up people go for good, also the ones that were deleted by hand'],
  'host/copy.ts': [1, 'A copy to download has everything, also what can still be brought back'],
  'providers/google-calendar.ts': [1, 'An event of somebody who was deleted is still ours, and not a new one from Google'],
  'providers/google-mail.ts': [6, 'The same email never comes in twice, and an answer or a bounce finds whom it is about'],
  'providers/google-sync.ts': [2, 'Taking out the email of a mailbox takes out all of it'],
  'providers/twilio-calls.ts': [2, 'What you write down about a call is kept, also when they were deleted during it'],
  'providers/twilio-handover.ts': [4, 'A call that is handed over ends and is written down, also when they were deleted during it'],
  'providers/twilio-sync.ts': [5, 'The same text or call never comes in twice, and what became of it is noted'],
  'providers/twilio-transcripts.ts': [1, 'What was said is kept with a call, also when they were deleted before it was written down'],
  'providers/twilio.ts': [1, 'A text that is here already is not the one that got lost'],
  'services/booking.ts': [3, 'Whoever books or moves theirs is found, and comes back'],
  'services/calendars.ts': [2, 'A copy in Google of our own appointment is no second one that blocks the time, and a meeting moves along when its type goes'],
  'services/call-list.ts': [1, 'A phone that rang today does not ring again, whoever it was for'],
  'services/companies.ts': [1, 'The form for a new company offers to bring back the old one'],
  'services/contact-bulk.ts': [4, 'Somebody in a file who was deleted comes back instead of being added again, and a message to many that is stopped is stopped for them too. An import also asks which of them somebody sees'],
  'services/contacts.ts': [6, 'The same address or company is not there twice, do not disturb counts for everybody at an address, and deleting for good'],
  'services/email-log.ts': [3, 'What happens to an email that went out is noted, whoever got it'],
  'services/fields.ts': [1, 'A choice that is renamed is renamed everywhere'],
  'services/files.ts': [2, 'Files stay on the disk as long as they can come back'],
  'services/forms.ts': [2, 'An answer is never taken in twice, and a limit counts everybody who answered'],
  'services/leave.ts': [3, 'What somebody had who left the team is somebody else\'s, also when it is deleted and comes back later'],
  'services/many.ts': [6, 'What went to many people counts whoever got it, and is stopped or put in line again for everybody'],
  'services/messages.ts': [9, 'Messages, calls and what became of them find whom they are about, and nothing goes out to somebody deleted a moment ago'],
  'services/opportunities.ts': [1, 'Deals move along when their stage goes, or the database would take them along'],
  'services/sync.ts': [1, 'The name of a record that Supabase did not take'],
  'services/tasks.ts': [1, 'A task keeps its rule for repeating'],
  'services/trash.ts': [4, 'The place that brings back and deletes for good'],
  'services/widget.ts': [1, 'The same message from the website never comes in twice'],
  'sync/apply.ts': [1, 'Supabase and other computers get everything'],
  'sync/engine.ts': [2, 'Supabase and other computers get everything'],
  'sync/files.ts': [3, 'Supabase and other computers get everything'],
  'workflows/answers.ts': [3, 'Bounced and unsubscribed count for them too, also when they asked for it in an answer'],
  'workflows/engine.ts': [3, 'Turning an automation off stops it for them too, and a deal that was deleted is no reason to get everything again'],
  'workflows/events.ts': [1, 'An automation about a deleted deal hears of an answer, for when it comes back'],
  'workflows/live.ts': [2, 'They go on by the newest steps once they are back'],
  'workflows/people.ts': [6, 'Whoever is on a list again comes back with their company, and gets nothing twice'],
  'workflows/runs.ts': [2, 'The run and person that a step or an unsubscribe is about, and its log'],
  'workflows/store.ts': [1, 'What was only practice is forgotten for them too'],
}
/** `all_messages` instead of `messages`: the whole table, in one question together with others that leave out what is deleted. */
const ALL: Record<string, [n: number, why: string]> = {
  'services/automation-stats.ts': [4, 'Texts that went out'],
  'services/email-report.ts': [3, 'What answers to emails meant, and from where and with which words they went out'],
  'services/metric-sources.ts': [11, 'Messages, answers, calls and AI costs on dashboards, and what each teammate did'],
  'services/protection.ts': [1, 'How many at one company got an email today'],
  'services/reports.ts': [8, 'Messages, answers, calls and AI costs in Reports'],
  'services/search.ts': [1, 'Only to read the index first. The next line leaves them out'],
  'services/trash.ts': [6, 'The list of what is deleted. Also the contacts of deals that go or come back'],
  'start.ts': [1, 'Whether something is on its way right now, before this copy stops'],
  'workflows/store.ts': [1, 'Somebody went through it for real, so it does not start over'],
}
/** A question inside a change is not looked at, because a change is made to everything there is. */
const INSIDE: Record<string, [n: number, why: string]> = {
  'services/contacts.ts': [2, 'Merging takes over every tag, and deleting for good remembers every text'],
  'services/conversations.ts': [1, 'What the one before had read is read for whoever takes over, one conversation at a time'],
  'services/email-log.ts': [2, 'An email that never went out is only forgotten once its message is gone for good'],
  'services/leave.ts': [1, 'A version of an automation that somebody is still in goes on, also for whoever was deleted and comes back'],
  'services/messages.ts': [1, 'About one conversation that is open right now'],
  'services/tags.ts': [1, 'A tag that becomes another one does so for everybody'],
  'services/trash.ts': [2, 'Putting aside, and an automation that goes on for whoever came back'],
  'workflows/boxes.ts': [1, 'Whoever was deleted asks anew whose mailbox it is too, or they would stand in line for ever once they are back'],
  'workflows/store.ts': [1, 'An automation is not finished while anybody is in it'],
}

describe('every way around the one place that leaves out what is deleted', () => {
  it('is on the list: questions that ask for everything', () => {
    expect(found(/\bwithDeleted\(/g, ['db/index.ts'])).toEqual(numbers(WITH))
    expect(found(new RegExp(`\\ball_(${NAMES})\\b`, 'g'), ['db/eyes.ts'])).toEqual(numbers(ALL))
  })
  it('is on the list: questions inside a change', () => {
    const inside = new RegExp(`(?:sql\`\\s*(?:insert|update|delete)\\b|\\b(?:db|tx)\\.(?:update|delete|insert)\\()[^\\n]*(?:\\bselect\\b[^\\n]*?\\b(?:from|join)\\s+(?:\\$\\{(?!JSON)\\w+\\}|${NAMES})|\\.select\\([^\\n]*?\\.from\\((?!customFields|smartLists))`, 'g')
    expect(found(inside, files.map(f => f.at).filter(f => /^(db|sync)\//.test(f)))).toEqual(numbers(INSIDE))
  })
  it('is on the list: anything that reads the file without asking db/index.ts, or names a table by its place', () => {
    // The database that is updated, copied, moved online and back or converted as a whole, and the box where news from Supabase waits.
    expect(Object.keys(found(/new Database\(/g))).toEqual(['db/index.ts', 'db/update.ts', 'host/move.ts', 'host/online.ts', 'host/update.ts', 'lib/backup.ts', 'sync/apply.ts', 'sync/convert.ts'])
    expect(found(new RegExp(`\\b(main|temp)\\.(${NAMES})\\b`, 'g'), ['db/eyes.ts'])).toEqual({ 'services/metric-sources.ts': 1 })
    // exec takes several statements and looks at none of them. Only the copy of the short columns of messages is a question about people.
    expect(found(/\.exec\([^\n]*\bselect\b(?![^\n]*from sqlite_master)/gi, ['db/campaigns-to-automations.ts'])).toEqual({ 'sync/tables.ts': 1 })
    expect(files.find(f => f.at === 'services/metric-sources.ts')!.text).toContain("from messages m where ${WENT} or contact_id not in (select id from trash)`")
  })
  it('gives every reason in words', () => { for (const [, why] of [WITH, ALL, INSIDE].flatMap(l => Object.values(l))) expect(why.length).toBeGreaterThan(15) })
})

describe('the one place', () => {
  it('knows for every table what goes with something deleted, and a new one that belongs to somebody has to be decided', () => {
    // email_sends and email_events are what reports count from.
    const stays = Object.values(schema).filter(t => is(t, SQLiteTable)).map(t => getTableConfig(t as SQLiteTable)).filter(t => STAYS[t.name] === null && t.columns.some(c => /^(contact|company|opportunity|conversation|message)Id$/.test(c.name))).map(t => t.name)
    expect(stays.sort()).toEqual(['email_events', 'email_sends', 'trash'])
    expect(Object.keys(STAYS).sort()).toEqual(Object.keys(RULES).sort())
  })
  it('knows every trigger that is about a deal', () => { expect([...ABOUT_DEALS].sort()).toEqual(TRIGGERS.filter(t => t.scopes.includes('opportunity')).map(t => t.type).sort()) })
  it('is asked for every question, however it is put', () => {
    const { db, sqlite, contacts, trash, withDeleted, seesDeleted } = schema, name = getTableName(contacts)
    for (const id of ['here', 'gone']) db.insert(contacts).values({ id, firstName: id }).run()
    db.insert(trash).values({ id: 'gone', contactId: 'gone', deletedAt: 1 }).run()
    const ways: Record<string, () => unknown> = {
      select: () => db.select({ id: contacts.id }).from(contacts).all().map(c => c.id), query: () => db.query.contacts.findMany().sync().map(c => c.id), count: () => Array(sqlite.prepare('select count(*) from contacts').pluck().get()).fill('here'),
      raw: () => sqlite.prepare(`select id from ${name}`).pluck().all(), quoted: () => sqlite.prepare('SELECT "id" FROM "contacts"').pluck().all(), nested: () => sqlite.prepare('with x as (select id from contacts) select id from x').pluck().all(),
      transaction: () => db.transaction(tx => tx.select({ id: contacts.id }).from(contacts).all().map(c => c.id)), kept: () => db.select({ id: contacts.id }).from(contacts).prepare().all().map(c => c.id),
    }
    for (const [way, ask] of Object.entries(ways)) expect(ask(), way).toEqual(['here'])
    expect(withDeleted(() => ways.select())).toHaveLength(2)
    expect(sqlite.prepare('select id from all_contacts').pluck().all()).toHaveLength(2)
    // It ends with what it was for, also when that goes wrong, and never reaches into what runs meanwhile.
    expect(() => withDeleted(() => { throw new Error('no') })).toThrow('no')
    expect(() => withDeleted(async () => {})).toThrow('cannot wait')
    expect(seesDeleted()).toBe(false)
  })
})
