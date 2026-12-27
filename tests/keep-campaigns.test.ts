import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { between, DATA, STEPS, take, versionOf } from '../server/db/update.ts'
import type { Outgoing } from '../server/services/email-dress.ts'
import { at, HOUR, NOW, oldCampaigns, oldId, ZONE } from './old-campaigns.ts'

/** Nobody may ever lose a campaign. 0006 turns each one into an automation, and everyone in it goes on from where they were. */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })
const V5 = STEPS[5].when, V6 = STEPS[6].when, V4 = STEPS[4].when
type Row = Record<string, any>
const folders: string[] = []
afterAll(() => { for (const f of folders) fs.rmSync(f, { recursive: true, force: true }) })
const temp = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-keep-')); folders.push(dir); return dir }
/** A database that stopped before the update, with campaigns in it. */
function before(file = ':memory:', version = V5, turned = false) {
  const db = new Database(file)
  db.pragma('foreign_keys = OFF')
  take(db, between(0, version)); oldCampaigns(db, turned)
  expect(db.pragma('foreign_key_check')).toEqual([])
  return db
}
/** What the update does with a database, without the copy and the waiting around it. Those run for real further down. */
function bringUpToDate(db: Database.Database) {
  db.transaction(() => take(db, between(versionOf(db), DATA)))()
  expect(db.pragma('foreign_key_check')).toEqual([])
}
const tables = (db: Database.Database) => Object.fromEntries((db.prepare(`select name from pragma_table_list where schema = 'main' and type = 'table' and name not glob 'sqlite*'`).pluck().all() as string[]).sort().map(t => [t, (db.prepare(`select * from "${t}"`).all() as Row[]).map(r => JSON.stringify(r)).sort()]))

describe('what a campaign becomes', () => {
  const db = before()
  bringUpToDate(db)
  const all = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as Row[], one = (sql: string, ...args: unknown[]) => all(sql, ...args)[0]

  it('keeps a draft that was never started, word for word', () => {
    const { draft, settings, ...w } = one(`select * from workflows where id = 'draft'`)
    expect(w).toEqual({ id: 'draft', name: 'Spring outreach', description: null, status: 'draft', version_id: null, practice: 0, paused_reason: null, launched_at: null, finished_at: null, wordings_off: '[]', member_id: null, edited_id: null, edited_at: null, folder: null, created_at: at(1), updated_at: at(2) })
    const wait = (id: string, days: number) => ({ id, type: 'wait', config: expect.objectContaining({ mode: 'duration', duration: { amount: days, unit: 'days' } }) })
    expect(JSON.parse(draft)).toEqual({ triggers: [], steps: [
      { id: 'd1', type: 'send_email', config: { thread: 'new', approve: false, wordingId: 'd1-a', subject: 'Question about [their product]', html: '<p>Hi {{contact.first_name | there}}, I saw [something specific].</p>' } }, wait('wait_1', 3),
      { id: 'd2', type: 'send_email', config: { thread: 'reply', approve: false, wordingId: 'd2-a', subject: '', html: '<p>Following up. [One line about a result]</p>' } }, wait('wait_2', 4),
      { id: 'd3', type: 'send_email', config: { thread: 'reply', approve: false, wordingId: 'd3-a', subject: '', html: '<p>Last one from me.</p>' } },
    ] })
    expect(JSON.parse(settings)).toEqual({
      allowReentry: false, stopOnResponse: true, window: null,
      email: { mailboxes: ['a', 'b'], mailboxTags: ['cold'], shares: null, sharesSince: 0, trackOpens: true, trackClicks: false, textOnly: 'all', cc: [], bcc: [], optOut: 'link', optOutText: 'No more of these', optOutHeader: true, autoPick: 'replies' },
      sending: {
        windows: [{ days: ['mon', 'tue', 'wed', 'thu'], start: '08:30', end: '16:00' }], timezone: 'America/Denver', startDate: '2027-06-01', endDate: '2027-12-24', dailyLimit: 40, newPerDay: 12, followUpsFirst: false, gapMin: null, gapRandom: null, perCompanyDay: null,
        stopOnAutoReply: true, stopForCompany: false, pauseOnBounces: false, bounceLimit: null, onInterested: { pipelineId: 'pipe', stageId: 'stage' }, includeCustomers: true, includeBusy: true, sharedAddresses: true,
      },
    })
  })

  it('keeps every wording, which ones were switched off, and which emails were replies', () => {
    const w = one(`select * from workflows where id = 'running'`), { steps } = JSON.parse(w.draft)
    expect(steps.map((s: Row) => s.id)).toEqual(['one', 'wait_1', 'two', 'wait_2', 'three'])
    expect(steps[0].config).toEqual({ thread: 'new', approve: false, wordingId: 'one-a', subject: 'Quick question', html: '<p>One A for {{contact.first_name}}</p>', others: [{ id: 'one-b', subject: 'An idea', html: '<p>One B</p>' }, { id: 'one-c', subject: 'Weak', html: '<p>One C</p>' }] })
    expect([steps[2].config.thread, steps[4].config.thread, steps[4].config.subject, JSON.parse(w.wordings_off)]).toEqual(['reply', 'new', 'Something new', ['one/one-c']])
    // What people go through is what they went through before.
    expect(one(`select v.* from workflow_versions v where v.id = ?`, w.version_id)).toMatchObject({ workflow_id: 'running', version: 1, graph: w.draft, settings: w.settings, created_at: at(7) })
  })

  it('pauses what was running, and leaves the rest as it was', () => {
    expect(all('select id, status, practice, paused_reason, launched_at, finished_at from workflows order by id')).toEqual([
      { id: 'draft', status: 'draft', practice: 0, paused_reason: null, launched_at: null, finished_at: null }, { id: 'over', status: 'published', practice: 0, paused_reason: null, launched_at: at(3), finished_at: at(4) },
      { id: 'played', status: 'paused', practice: 1, paused_reason: 'Updated. Look it over and carry on', launched_at: NOW - HOUR, finished_at: null }, { id: 'running', status: 'paused', practice: 0, paused_reason: 'Updated. Look it over and carry on', launched_at: at(7), finished_at: null },
      { id: 'stopped', status: 'paused', practice: 0, paused_reason: 'Too many emails bounced, 5 of 50. Check the addresses before you carry on', launched_at: at(3), finished_at: null },
    ])
  })

  it('says in the bell which ones it paused, and only those', () => {
    const told = (id: string, name: string, when: number) => ({ title: `"${name}" was paused`, body: 'Updated. Look it over and carry on.', link: `/workflows/${id}`, read_at: null, created_at: when })
    // Dated by the last thing it did, because every computer has to write the same.
    expect(all(`select title, body, link, read_at, created_at from notifications where id <> 'bell' order by title`)).toEqual([told('running', 'Agencies', at(15, 14)), told('played', 'Only practice', NOW - 60_000)])
  })

  it('leaves everyone where they were', () => {
    const who = Object.fromEntries(all(`select p.contact_id who, p.id, p.run_id, p.start_at, p.left_out, p.paused_reason, p.mailbox_id, p.interest, r.status, r.step_id, r.resume_at, r.turn_at, r.outcome, r.reason, r.finished_at from workflow_people p left join workflow_runs r on r.id = p.run_id where p.workflow_id = 'running'`).map(({ who, ...r }) => [who, Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null))]))
    const is = (id: string, row: Row) => expect(who[id], id).toEqual({ id: `lead-${id}`, ...row }), run = (id: string, row: Row) => is(id, { run_id: `lead-${id}`, mailbox_id: 'a', ...row })
    is('fresh', {}); is('held', { start_at: at(17) }); is('waiting-pause', {}); is('never', { left_out: 'Already a customer' })
    run('middle', { status: 'waiting', step_id: 'wait_1', resume_at: at(18), mailbox_id: 'b' }); run('due', { status: 'waiting', step_id: 'wait_2', resume_at: at(16) }); run('away', { status: 'waiting', step_id: 'wait_1', resume_at: at(28), interest: 'out_of_office' })
    run('blank', { status: 'waiting', step_id: 'two', turn_at: at(9, 11), paused_reason: 'Blank: lead.color' }); run('resting', { status: 'waiting', step_id: 'wait_1', resume_at: at(17) }); run('went-on', { status: 'waiting', step_id: 'wait_1', resume_at: at(17), interest: 'later' })
    run('on-its-way', { status: 'waiting', step_id: 'one', turn_at: NOW - 5 * 60_000 }); is('not-gone', { run_id: 'lead-not-gone', status: 'waiting', step_id: 'one', turn_at: NOW - 60_000 })
    run('said-yes', { status: 'removed', step_id: 'wait_1', outcome: 'replied', reason: 'They replied', interest: 'meeting', finished_at: at(10, 15) }); run('came-back', { status: 'removed', step_id: 'wait_1', outcome: 'bounced', reason: 'No such address', finished_at: at(8, 13) })
    run('said-stop', { status: 'removed', step_id: 'wait_2', outcome: 'unsubscribed', reason: 'They unsubscribed', interest: 'not_interested', finished_at: at(11, 16) }); run('taken-off', { status: 'removed', step_id: 'wait_1', outcome: 'stopped', reason: 'You stopped it', finished_at: at(9, 16) })
    run('through', { status: 'completed', finished_at: at(15, 14) })
    expect(Object.keys(who)).toHaveLength(17)
    expect(all(`select contact_id from workflow_people where workflow_id = 'running' and paused_at is not null order by 1`).map(r => r.contact_id)).toEqual(['blank', 'resting', 'waiting-pause'])
    expect(one(`select vars, source, started_at, first_email_at, last_email_at, first_answer_at, last_answer_at, interest_at from workflow_people where contact_id = 'said-yes'`)).toEqual({ vars: '{"color":"said-yes blue"}', source: 'your contacts', started_at: at(9, 12), first_email_at: at(9, 12), last_email_at: at(9, 12), first_answer_at: at(10, 14, 30), last_answer_at: at(10, 15), interest_at: at(10, 15, 2) })
    // Whoever was taken out is not in it any more, and it is still known that they were.
    expect(one(`select id, status, outcome, reason from workflow_runs where contact_id = 'left'`)).toEqual({ id: 'lead-left', status: 'removed', outcome: 'stopped', reason: 'You took them out' })
    expect(all(`select step_id, created_at from workflow_logs where run_id = 'lead-through' order by created_at`)).toEqual([{ step_id: 'one', created_at: at(7, 10) }, { step_id: 'two', created_at: at(10, 10) }, { step_id: 'three', created_at: at(15, 14) }])
  })

  it('keeps every email with what came of it, and says which automation it is from', () => {
    const was = before()
    expect(all(`select token, contact_id, step_id, variant_id, mailbox_id, sent_at, practice, opened_at, clicked_at, replied_at, auto_replied_at, bounced_at, unsubscribed_at, positive, workflow_id from email_sends order by token`)).toEqual(was.prepare(`select token, contact_id, step_id, variant_id, mailbox_id, sent_at, practice, opened_at, clicked_at, replied_at, auto_replied_at, bounced_at, unsubscribed_at, positive, campaign_id workflow_id from email_sends order by token`).all())
    expect(all('select e.type, e.at, e.machine, e.url, s.token from email_events e join email_sends s on s.message_id = e.message_id order by e.id')).toEqual(was.prepare('select e.type, e.at, e.machine, e.url, s.token from email_events e join email_sends s on s.message_id = e.message_id order by e.id').all())
    expect(all('select distinct paced from email_sends')).toEqual([{ paced: 1 }])
    const facts = 'contact_id, subject, body, thread_id, rfc_message_id, provider_id, source, mailbox_id, created_at'
    expect(all(`select ${facts}, workflow_id from messages order by contact_id, created_at`)).toEqual(was.prepare(`select ${facts}, campaign_id workflow_id from messages order by contact_id, created_at`).all())
    expect(all(`select m.contact_id, m.step_id, m.run_id, s.run_id also from messages m join email_sends s on s.message_id = m.id where m.contact_id in ('due', 'left', 'earlier') order by m.contact_id, m.created_at`)).toEqual([{ contact_id: 'due', step_id: 'one', run_id: 'lead-due', also: 'lead-due' }, { contact_id: 'due', step_id: 'two', run_id: 'lead-due', also: 'lead-due' }, { contact_id: 'earlier', step_id: 'one', run_id: null, also: null }, { contact_id: 'left', step_id: 'one', run_id: 'lead-left', also: 'lead-left' }])
    // On the timeline each one still leads to its email.
    expect(one(`select count(*) n from activities a where type = 'email_sent' and not exists (select 1 from messages m where m.id = json_extract(a.meta, '$.messageId'))`).n).toBe(0)
    expect(one(`select status, scheduled_at from messages where contact_id = 'on-its-way'`)).toEqual({ status: 'failed', scheduled_at: null })
    expect(one(`select error from messages where contact_id = 'not-gone'`).error).toBe('It was on its way when the CRM was updated, so it was held back.')
    was.close()
  })

  it('turns around whatever named a campaign', () => {
    expect(all(`select id, meta from activities where type like 'campaign_%' order by id`).map(a => [a.id, JSON.parse(a.meta)])).toEqual([
      ['label-1', { workflowId: 'running', personId: 'lead-said-yes', interest: 'interested' }], ['label-2', { workflowId: 'running', personId: 'lead-said-yes', interest: 'meeting', opportunityId: 'deal' }], ['label-3', { workflowId: 'running', personId: 'lead-said-stop', interest: 'not_interested' }], ['note', { workflowId: 'running' }],
    ])
    expect(JSON.parse(one('select scope from agents').scope)).toEqual({ channels: ['email'], workflowIds: ['running', 'draft'] })
    expect(one('select link from notifications').link).toBe('/workflows/over')
    expect(JSON.parse(one(`select value from settings where key = 'campaign_bounces_from'`).value)).toEqual({ stopped: at(5) })
  })
})

describe('what is about a campaign or one of its emails', () => {
  const row = (db: Database.Database, table: string, values: Row) => db.prepare(`insert into ${table} (${Object.keys(values).map(k => `"${k}"`).join(', ')}) values (${Object.keys(values).map(k => `@${k}`).join(', ')})`).run(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v && typeof v === 'object' ? JSON.stringify(v) : v])))

  it('still knows which email an automation started with, and what another computer has to be told about', () => {
    const db = before(), mail = oldId('lead-middle', 'one'), graph = { triggers: [], steps: [] }
    row(db, 'workflows', { id: 'w', name: 'Opened it', status: 'published', draft: graph, settings: {}, version_id: 'v', created_at: at(1), updated_at: at(1) }); row(db, 'workflow_versions', { id: 'v', workflow_id: 'w', version: 1, graph, settings: {}, created_at: at(1) })
    row(db, 'workflow_runs', { id: 'opened', workflow_id: 'w', version_id: 'v', contact_id: 'middle', status: 'waiting', vars: { messageId: mail, sentAt: 1 }, trigger: { type: 'campaign_event' }, created_at: at(15, 12) })
    row(db, 'waiting_events', { id: 'e', event: { type: 'email.unsubscribed', contactId: 'middle', messageId: mail, data: { sendId: mail, campaignId: 'running', leadId: 'lead-middle' } }, created_at: at(16) })
    bringUpToDate(db)
    const now = db.prepare(`select id from messages where contact_id = 'middle'`).pluck().get(), of = (sql: string) => JSON.parse(db.prepare(sql).pluck().get() as string)
    expect(now).not.toBe(mail)
    expect(of(`select vars from workflow_runs where id = 'opened'`)).toEqual({ messageId: now, sentAt: 1 })
    expect(of('select event from waiting_events')).toMatchObject({ type: 'email.unsubscribed', contactId: 'middle', messageId: now, data: { sendId: now, workflowId: 'running', personId: 'lead-middle', runId: 'lead-middle' } })
  })

  it('goes on counting only campaigns on a dashboard', () => {
    const db = before(), widget = (source: string, filters?: object) => ({ title: source, query: { source, ...(filters && { filters }) } }), one = { field: 'person.status', op: 'is', value: 'done' }, any = { match: 'any', conditions: [one, one] }
    row(db, 'dashboards', { id: 'd', name: 'Mine', widgets: [widget('campaign_people'), widget('campaign_people', { match: 'any', conditions: [one] }), widget('campaign_people', any), widget('campaign_results'), widget('contacts'), { title: 'Only words', text: 'campaign_people' }], created_at: at(1), updated_at: at(1) })
    bringUpToDate(db)
    const only = (kind: string, ...more: object[]) => ({ match: 'all', conditions: [...more, { field: `${kind}.list`, op: 'is_true' }] })
    expect(JSON.parse(db.prepare('select widgets from dashboards').pluck().get() as string).map((w: Row) => w.query)).toEqual([{ source: 'automation_people', filters: only('person') }, { source: 'automation_people', filters: only('person', one) }, { source: 'automation_people', filters: any }, { source: 'automation_results', filters: only('result') }, { source: 'contacts' }, undefined])
  })

  it('answers in their own thread, and never repeats an email, when two contacts in it were merged', () => {
    const db = before()
    /** What is left of the other one: the emails, under the contact that was kept. */
    const got = (who: string, lead: string, step: string, when: number, thread: string) => {
      const id = oldId(lead, step)
      row(db, 'messages', { id, conversation_id: `v-${who}`, contact_id: who, channel: 'email', direction: 'out', status: 'sent', subject: thread, body: 'Hi', thread_id: thread, source: 'campaign', campaign_id: 'running', created_at: when })
      row(db, 'email_sends', { message_id: id, token: id, contact_id: who, campaign_id: 'running', lead_id: lead, step_id: step, variant_id: 'x', mailbox_id: 'b', sent_at: when, practice: 0 })
    }
    // Both had the first one. And somebody new was merged with one who had it.
    got('middle', 'lead-other', 'one', at(15, 16), 't-other'); got('fresh', 'lead-early', 'one', at(15, 9), 't-early')
    bringUpToDate(db)
    const all = (sql: string) => db.prepare(sql).all() as Row[]
    expect(all(`select thread_id from messages where run_id = 'lead-middle'`)).toEqual([{ thread_id: 't-middle' }])
    expect(all(`select count(*) n, count(distinct message_id) ids, count(run_id) mine from email_sends where contact_id = 'middle'`)).toEqual([{ n: 2, ids: 2, mine: 1 }])
    // They have had the first email, so the second one is next, as many days after it as for everyone.
    expect(all(`select status, step_id, resume_at, turn_at, json_extract(vars, '$.state.from') since from workflow_runs where id = 'lead-fresh'`)).toEqual([{ status: 'waiting', step_id: 'wait_1', resume_at: at(15, 9), turn_at: null, since: at(15, 9) }])
    expect(all(`select thread_id from messages where run_id = 'lead-fresh'`)).toEqual([{ thread_id: 't-early' }])
  })
})

describe('on every computer, whatever happens', () => {
  it.each([['0004', V4], ['0005', V5]])('makes the same of it, from %s', async (_, version) => {
    const one = before(':memory:', version), two = before(':memory:', version, true)
    bringUpToDate(one); await new Promise(resolve => setTimeout(resolve, 1_100)); bringUpToDate(two)
    expect(tables(two)).toEqual(tables(one))
  })

  it('is as it was when it is killed in the middle, and goes through the next time', async () => {
    const dir = temp(), file = path.join(dir, 'crm.db'), db = before(file)
    db.pragma('journal_mode = WAL')
    // Every person takes a while, so there is time to pull the plug.
    db.exec(`create trigger slow after insert on workflow_runs begin select (with recursive n(x) as (select 1 union all select x + 1 from n where x < 3000000) select sum(x) from n); end`)
    const was = tables(db)
    db.close()
    const start = () => spawn(process.execPath, ['-e', `import(${JSON.stringify(new URL('../server/db/index.ts', import.meta.url).href)}).then(() => { console.log('ready'); process.exit(0) })`], { env: { ...process.env, VITEST: '', CRM_DB_MEMORY: '', CRM_DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'inherit'] })
    const p = start()
    let said = ''
    p.stdout!.on('data', d => { said += d })
    await vi.waitFor(() => expect(fs.readdirSync(path.join(dir, 'backups/updates')).filter(f => f.endsWith('.db'))).toHaveLength(1), 120_000)
    // Long enough to be well into it, and far from done.
    await new Promise(resolve => setTimeout(resolve, 700))
    p.kill('SIGKILL')
    await new Promise(resolve => p.on('close', resolve))
    expect(said).not.toContain('ready')
    const after = new Database(file)
    expect(tables(after)).toEqual(was)
    after.exec('drop trigger slow')
    after.close()
    const again = start()
    expect(await new Promise(resolve => again.on('close', resolve))).toBe(0)
    const done = new Database(file, { readonly: true }), straight = before()
    bringUpToDate(straight)
    expect(tables(done)).toEqual(tables(straight))
    done.close()
  })

  it('stops anything that runs the file without the part in code, before a campaign is lost', () => {
    const db = before()
    expect(() => db.transaction(() => { for (const s of STEPS.find(s => s.when === V6)!.sql) db.exec(s) })()).toThrow('no such function: in_code')
    expect(db.prepare('select count(*) from campaigns').pluck().get()).toBe(5)
  })

  it('takes seconds, also with 20,000 people', () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = OFF')
    take(db, between(0, V5)); oldCampaigns(db)
    db.exec(`with recursive n(x) as (select 1 union all select x + 1 from n where x < 20000) insert into contacts (id, email, created_at, updated_at) select 'c' || x, 'c' || x || '@example.com', 1, 1 from n;
      insert into conversations (id, contact_id, created_at) select 'v' || id, id, 1 from contacts where id glob 'c[0-9]*';
      insert into campaign_leads (id, campaign_id, contact_id, status, step_id, next_at, mailbox_id, last_sent_at, created_at) select 'l' || id, 'running', id, 'active', 'three', ${NOW}, 'a', ${at(11)}, ${at(2)} from contacts where id glob 'c[0-9]*'`)
    for (const [step, when] of [['one', at(8)], ['two', at(11)]] as const) db.exec(`insert into messages (id, conversation_id, contact_id, channel, direction, status, campaign_id, created_at) select '${step}-' || id, 'v' || id, id, 'email', 'out', 'sent', 'running', ${when} from contacts where id glob 'c[0-9]*';
      insert into email_sends (message_id, token, contact_id, campaign_id, lead_id, step_id, variant_id, mailbox_id, sent_at) select '${step}-' || id, '${step}-' || id, id, 'running', 'l' || id, '${step}', 'x', 'a', ${when} from contacts where id glob 'c[0-9]*';
      insert into activities (id, type, title, contact_id, meta, created_at) select '${step}-' || id, 'email_sent', 'x', id, json_object('messageId', '${step}-' || id), ${when} from contacts where id glob 'c[0-9]*'`)
    const from = Date.now()
    bringUpToDate(db)
    expect(Date.now() - from).toBeLessThan(30_000)
    expect(db.prepare(`select count(*) from workflow_runs where step_id = 'wait_2' and status = 'waiting'`).pluck().get()).toBe(20_001)
  })
})

/** The real thing on top of it: the CRM opens the old database, and everything after that is the engine. */
const gmail = vi.hoisted(() => ({ of: undefined as unknown as typeof import('./campaign-world.ts').fakeProvider }))
vi.mock('../server/providers/google-sync.ts', async original => ({ ...await original<object>(), refreshMailbox: async () => {}, accountHealth: () => ({ connected: true, lastSyncAt: null, problem: null }) }))
vi.mock('../server/providers/index.ts', async original => {
  const real = await original<typeof import('../server/providers/index.ts')>()
  return { ...real, emailProvider: (_: unknown, id?: string | null) => gmail.of(id ?? 'main'), providerFor: (m: Outgoing, c: { sample: boolean }) => (m.provider === 'practice' ? real.providerFor(m, c as never) : gmail.of(m.mailboxId ?? 'main')) }
})
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async () => true }))
describe('and then it goes on', async () => {
  before(path.join(process.env.CRM_DATA_DIR!, 'crm.db')).close()
  delete process.env.CRM_DB_MEMORY
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const [{ sqlite }, w, { listPeople, addPeople, listActivity }, { listSummaries, publish, saveWorkflow, summaryOf }, { checkWorkflow }, { reportOne }, { getWorkflow }, bus, { setAccount }, { onAnswer }, { onCrmEvent }, { recoverStuck }] = await Promise.all([
    import('../server/db/index.ts'), import('./campaign-world.ts'), import('../server/workflows/people.ts'), import('../server/workflows/store.ts'), import('../server/workflows/check.ts'), import('../server/services/email-report.ts'), import('../server/workflows/runs.ts'), import('../server/lib/bus.ts'), import('../server/lib/settings.ts'),
    import('../server/workflows/answers.ts'), import('../server/workflows/events.ts'), import('../server/services/messages.ts'),
  ])
  gmail.of = w.fakeProvider
  const { world } = w, got = (who: string) => world.sent.filter(s => s.contactId === who && s.at >= NOW).map(s => [s.subject, s.mailbox, s.threadId])
  const newId = (lead: string) => sqlite.prepare('select id from messages where rfc_message_id = ?').pluck().get(`<${oldId(lead, 'one')}@example.com>`) as string
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); setAccount({ timezone: ZONE, ownerName: 'Sam Reed' }); bus.onEvent(onCrmEvent); bus.onEvent(onAnswer) })
  afterAll(() => vi.useRealTimers())

  it('shows them in the list and says what is still to do', () => {
    expect(listSummaries().map(s => [s.id, s.campaign, s.hasUnpublishedChanges, s.people.total]).sort()).toEqual([['draft', true, false, 0], ['over', true, false, 1], ['played', true, false, 1], ['running', true, false, 17], ['stopped', true, false, 1]])
    expect(checkWorkflow('draft').problems.map(p => p.message)).toEqual(expect.arrayContaining(['Email 1 still says [their product]', 'Email 2 still says [One line about a result]']))
    expect(checkWorkflow('running').problems).toEqual([])
    const said = Object.fromEntries(listPeople('running', { limit: 100 }).rows.map(p => [p.contactId, [p.status, p.where, p.note]]))
    expect(said).toMatchObject({
      fresh: ['waiting', 'Starts when you carry on', null], middle: ['active', 'Wait 3 days', null], due: ['active', 'Wait 5 days', null], away: ['active', 'Wait 3 days', 'Away until June 25'], blank: ['paused', 'On hold: color is blank', 'Blank: lead.color'], resting: ['paused', 'On hold', null], 'on-its-way': ['waiting', 'In line for Email 1', null],
      'said-yes': ['replied', 'Replied', null], 'came-back': ['bounced', 'Their email bounced', 'No such address'], through: ['done', 'Went through all of it', null], 'taken-off': ['stopped', 'Stopped', 'You stopped it'], never: ['stopped', 'Never started', 'Already a customer'],
    })
  })

  it('counts what the old report counted', () => {
    const r = reportOne(getWorkflow('running'))
    expect(r.totals).toMatchObject({ contacted: 13, sent: 17, opened: 3, clicked: 1, replied: 2, autoReplied: 1, positive: 1, bounced: 1, unsubscribed: 1, opportunities: 1, opportunityCents: 120_000, won: 1, wonCents: 120_000, meetings: 0 })
    expect(r.steps.map(s => [s.stepId, s.sent, s.variants.map(v => [v.variantId, v.sent, v.off])])).toEqual([['one', 13, [['one-a', 12, false], ['one-b', 1, false], ['one-c', 0, true]]], ['two', 3, [['two-a', 3, false]]], ['three', 1, [['three-a', 1, false]]]])
    expect(r.byDay.filter(d => d.sent).reduce((n, d) => n + d.sent, 0)).toBe(17)
    expect(r.interests).toEqual(expect.arrayContaining([{ interest: 'meeting', count: 1 }, { interest: 'later', count: 1 }, { interest: 'out_of_office', count: 1 }]))
    expect(listActivity('running', { type: 'note' }).map(a => a.detail)).toEqual(['Switched off wording C of email 1'])
  })

  it('sends nothing before somebody has looked at it', async () => {
    recoverStuck()
    await w.runDays(2, 10 * w.MIN)
    expect(world.sent).toEqual([])
    vi.setSystemTime(NOW)
  })

  it('then writes to everyone what they had not got yet, once, in the same thread and from the same mailbox', async () => {
    // Gmail has the one that was on its way, and finds it when it is asked.
    world.sent.push({ id: newId('lead-on-its-way'), at: NOW - 4 * 60_000, to: '', mailbox: 'a', subject: '', body: '', html: null, threadId: 't-on-its-way', contactId: 'on-its-way', cc: null, bcc: null, headers: {} })
    publish('running')
    await w.runDays(24, 10 * w.MIN)
    expect(got('due')).toEqual([['Something new', 'a', null]])
    expect(got('middle')).toEqual([['Re: An idea', 'b', 't-middle'], ['Something new', 'b', null]])
    expect(world.sent.find(s => s.contactId === 'middle')!.at).toBeGreaterThanOrEqual(at(18))
    for (const who of ['away', 'went-on', 'on-its-way']) expect(got(who), who).toEqual([['Re: Quick question', 'a', `t-${who}`], ['Something new', 'a', null]])
    expect(world.sent.find(s => s.contactId === 'away')!.at).toBeGreaterThanOrEqual(at(28))
    for (const who of ['fresh', 'held', 'not-gone']) expect(got(who).map(([subject]) => subject), who).toEqual([expect.stringMatching(/^(Quick question|An idea)$/), expect.stringMatching(/^Re: (Quick question|An idea)$/), 'Something new'])
    for (const who of ['blank', 'resting', 'waiting-pause', 'said-yes', 'came-back', 'said-stop', 'through', 'taken-off', 'never', 'left']) expect(got(who), who).toEqual([])
    expect(sqlite.prepare('select contact_id from email_sends where sent_at > 0 group by contact_id, workflow_id, step_id having count(*) > 1').all()).toEqual([])
    expect(summaryOf('running').people).toMatchObject({ total: 17, going: 3 })
  })

  it('never writes twice to someone who had it as a campaign, whatever is moved around later', async () => {
    const before = world.sent.length, w1 = getWorkflow('running'), [one, wait1, two, wait2, three] = w1.draft.steps
    saveWorkflow('running', { graph: { triggers: [], steps: [three, wait1, one, wait2, two] } })
    publish('running', { people: 'move', finished: true })
    await w.runDays(20, 10 * w.MIN)
    expect(world.sent.slice(before).filter(s => !['blank'].includes(s.contactId)).map(s => [s.contactId, s.subject])).toEqual([])
    expect(await addPeople('running', { contactIds: ['left'] })).toMatchObject({ added: 0, skipped: [{ reason: 'They have been through it before', count: 1 }] })
  })
})
