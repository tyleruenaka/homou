import Database from 'better-sqlite3'
import { eq, getTableName, is, sql } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'
import { Hono } from 'hono'
import { beforeAll, describe, expect, it } from 'vitest'
import { ABOUT_DEALS, hidden, idsIn, look, RULES, STAYS } from '../server/db/eyes.ts'
import * as schema from '../server/db/index.ts'
import { STEPS, take } from '../server/db/update.ts'
import type { Eyes, Sees } from '../shared/team.ts'

type Row = Record<string, any>
type World = Record<string, Row[]>

// ---- A database of today ----

function empty(links: boolean) {
  const db = new Database(':memory:')
  take(db, STEPS)
  db.exec('create temp table message_facts as select id, contact_id, conversation_id, channel, direction, created_at from messages')
  db.pragma(`foreign_keys = ${links ? 'ON' : 'OFF'}`)
  return db
}
const columnsOf = (db: Database.Database, t: string) => db.pragma(`table_info(${t})`) as { name: string; type: string; notnull: number; dflt_value: string | null; pk: number }[]
const known = Object.keys(RULES)
/** Fills in what a row must have and nobody asked for. */
function putter(db: Database.Database) {
  const must = new Map(known.map(t => [t, columnsOf(db, t).filter(c => c.notnull && c.dflt_value === null && c.name !== 'id')]))
  const ready = new Map<string, Database.Statement>()
  return (t: string, row: Row) => {
    const full: Row = { ...Object.fromEntries(must.get(t)!.map(c => [c.name, /int|real/i.test(c.type) ? 1 : c.name === 'name' || c.name === 'title' ? `${t} of ${row.id}` : `x${row.id ?? ''}`])), ...row }, names = Object.keys(full), key = `${t} ${names}`
    if (!ready.has(key)) ready.set(key, db.prepare(`insert into ${t} (${names.map(n => `"${n}"`)}) values (${names.map(n => `@${n}`)})`))
    ready.get(key)!.run(full)
    return full.id as string
  }
}

// ---- Random, and the same every time ----

function dice(seed: number) {
  const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 }
  const upTo = (n: number) => Math.floor(next() * n), pick = <T>(list: readonly T[]) => list[upTo(list.length)]
  return { upTo, pick, maybe: <T>(list: readonly T[], often = 0.5) => (list.length && next() < often ? pick(list) : null), id: () => [8, 4, 4, 4, 12].map(n => Array.from({ length: n }, () => upTo(16).toString(16)).join('')).join('-') }
}

const PEOPLE = ['owner', '5a3e1111-aaaa-4aaa-8aaa-000000000001', 'k1m-2222', 'lee_33']
const [OWNER, SAM, KIM, LEE] = PEOPLE
/** Everything there can be, handed out at random: with and without a person, a contact, a company and a deal, and every mix of them. */
function fill(db: Database.Database, seed: number) {
  const d = dice(seed), put = putter(db), many = (n: number, make: (i: number) => string) => Array.from({ length: n }, (_, i) => make(i))
  const who = (often = 0.7) => d.maybe(PEOPLE, often), id = () => d.id()
  db.transaction(() => {
    for (const p of PEOPLE) put('members', { id: p, name: p })
    const companies = many(6, () => put('companies', { id: id(), assigned_id: who(0.4) }))
    const contacts = many(12, i => put('contacts', { id: id(), first_name: `Name ${i}`, email: `person${i}@example.com`, company_id: d.maybe(companies), assigned_id: who() }))
    const pairs = new Set(many(d.upTo(12), () => `${d.pick(contacts)} ${d.pick(PEOPLE)}`))
    for (const p of pairs) put('contact_followers', { contact_id: p.split(' ')[0], member_id: p.split(' ')[1] })
    // One for everybody, one for Kim, and one for admins alone.
    const boards = many(3, () => put('pipelines', { id: id() })), steps = new Map(boards.map(p => [p, put('stages', { id: id(), pipeline_id: p })])), board = () => { const p = d.maybe(boards, 0.4) ?? boards[0]; return { pipeline_id: p, stage_id: steps.get(p)! } }
    put('settings', { key: 'pipeline_people', value: JSON.stringify({ [boards[1]]: [KIM], [boards[2]]: [] }) })
    const deals = many(10, () => put('opportunities', { id: id(), ...board(), contact_id: d.maybe(contacts, 0.6), company_id: d.maybe(companies), assigned_id: who(0.5), value_cents: d.upTo(1000) }))
    const about = () => ({ contact_id: d.maybe(contacts, 0.6), company_id: d.maybe(companies, 0.4), opportunity_id: d.maybe(deals, 0.4) })
    many(12, () => put('tasks', { id: id(), ...about(), assigned_id: who(0.5), member_id: who(0.5) }))
    const calendar = put('calendars', { id: id(), availability: '{}' })
    const meetings = many(10, () => put('appointments', { id: id(), calendar_id: calendar, contact_id: d.maybe(contacts, 0.6), opportunity_id: d.maybe(deals, 0.4), assigned_id: who(0.5), member_id: who(0.4), with_ids: JSON.stringify(PEOPLE.filter(() => !d.upTo(5))) }))
    for (const t of ['notes', 'activities']) many(12, () => put(t, { id: id(), ...about(), member_id: who(0.6) }))
    const tag = put('tags', { id: id() }), workflow = put('workflows', { id: id(), member_id: who() }), version = put('workflow_versions', { id: id(), workflow_id: workflow }), agent = put('agents', { id: id() })
    const messages: string[] = []
    for (const c of contacts) {
      if (d.upTo(3)) put('contact_tags', { contact_id: c, tag_id: tag })
      if (!d.upTo(4)) continue
      const talk = put('conversations', { id: id(), contact_id: c })
      for (const p of PEOPLE) if (d.upTo(2)) put('conversation_marks', { conversation_id: talk, member_id: p })
      many(d.upTo(4), i => { const m = put('messages', { id: id(), conversation_id: talk, contact_id: c, channel: d.pick(['sms', 'email', 'call']), direction: d.pick(['in', 'out']), status: 'sent', body: `Words ${i}`, member_id: who(), created_at: i + 1 }); messages.push(m); return m })
    }
    const contactOf = (m: string) => (db.prepare('select contact_id from messages where id = ?').pluck().get(m) as string)
    for (const m of messages) {
      if (!d.upTo(3)) put('calls', { id: id(), message_id: m, contact_id: contactOf(m), member_id: who() })
      if (d.upTo(2)) { put('email_sends', { message_id: m, contact_id: d.upTo(6) ? contactOf(m) : null, token: m }); put('email_events', { id: id(), message_id: m }) }
    }
    put('email_events', { id: id(), message_id: id() })
    many(14, () => put('files', { id: id(), ...about(), ...(!d.upTo(2) && { contact_id: null, company_id: null, opportunity_id: null }), message_id: d.maybe(messages, 0.2), folder: d.pick([null, 'Ask AI', 'Lead exports', 'Form answers', 'Brochures']), member_id: who(0.6) }))
    const runs = many(16, () => put('workflow_runs', { id: id(), workflow_id: workflow, version_id: version, contact_id: d.maybe(contacts, 0.8), opportunity_id: d.maybe(deals, 0.6), trigger: JSON.stringify({ type: d.pick(['manual', 'tag_added', ...ABOUT_DEALS]) }) }))
    for (const r of runs) put('workflow_logs', { id: id(), run_id: r, workflow_id: workflow })
    for (const c of contacts) if (d.upTo(2)) put('workflow_people', { id: id(), workflow_id: workflow, contact_id: c })
    const form = put('forms', { id: id(), content: '{}', settings: '{}' })
    const answers = many(12, () => put('form_answers', { id: id(), form_id: form, contact_id: d.maybe(contacts, 0.8), answers: '[]' }))
    const threads = new Map(many(7, () => d.id()).map(t => [t, who(0.8)]))
    for (const [t, p] of threads) if (d.upTo(3)) put('ai_threads', { id: t, member_id: p })
    const ai = many(24, () => { const chat = d.maybe([...threads], 0.4); return put('ai_runs', { id: id(), kind: d.pick(['assistant', 'assistant', 'agent', 'workflow', 'reply', 'brief', 'summary', 'other']), agent_id: d.maybe([agent], 0.3), contact_id: d.maybe(contacts, 0.4), thread_id: chat?.[0] ?? null, member_id: chat && d.upTo(5) ? chat[1] : who(0.8), cost_usd: 1 }) })
    many(14, () => put('approvals', { id: id(), run_id: d.maybe(ai, 0.8), contact_id: d.maybe(contacts), asked_id: who(0.3), args: '{}' }))
    // Some of the questions were asked by an automation, which has written that down.
    for (const r of runs) if (d.upTo(2)) db.prepare("update workflow_runs set vars = json_object('state', json_object('approvalId', ?)) where id = ?").run(put('approvals', { id: id(), args: '{}' }), r)
    const talks = db.prepare('select id from conversations').pluck().all() as string[], jobs = db.prepare('select id from tasks').pluck().all() as string[]
    many(16, () => put('notifications', { id: id(), member_id: who(0.8), link: d.pick([null, '/review', `/contacts/${d.pick(contacts)}`, `/conversations/${d.pick(talks)}`, `/tasks?open=${d.pick(jobs)}`, `/opportunities?deal=${d.pick(deals)}`, `/calendar?appointment=${d.pick(meetings)}`, `/forms/${form}?tab=answers&answer=${d.pick(answers)}`]) }))
    // Deleted since, and not brought back yet.
    for (const [column, all, n] of [['contact_id', contacts, 3], ['company_id', companies, 2], ['opportunity_id', deals, 3]] as const) for (const x of all.toSorted(() => d.upTo(3) - 1).slice(0, d.upTo(n + 1))) put('trash', { id: x, [column]: x, member_id: who(0.7), deleted_at: 1 })
    for (const t of ['smart_lists', 'dashboards', 'templates']) many(5, () => put(t, { id: id(), member_id: who(0.6), ...(t === 'smart_lists' && { filters: '{}' }) }))
    for (const [box, whose] of [['main', d.maybe([OWNER])], ['box-sam', SAM], ['box-kim', KIM], ['box-team', null]] as const) {
      put('mailboxes', { id: box, email: `${box}@example.com`, member_id: whose })
      put('google_calendars', { id: `${box}/primary`, account_id: box, calendar_id: 'primary' })
      put('google_events', { id: id(), title: `Title in ${box}`, link: 'https://example.com', attendees: `["${box}"]`, calendar_id: box === 'main' ? d.maybe(['main/primary']) : `${box}/primary` })
    }
    put('google_events', { id: id(), title: 'From a calendar that is gone', calendar_id: 'gone/primary' })
    for (const t of ['member_logins', 'sessions', 'links', 'sign_in_steps', 'audit']) for (const p of [SAM, KIM]) put(t, { ...(t === 'member_logins' ? {} : { id: id() }), member_id: p })
    put('sign_in_tries', { key: 'k' }); put('assign_log', { id: id(), by_id: SAM }); put('numbers', { number: '+14155550134', member_id: KIM }); put('settings', { key: 'home_brief', value: '1' })
    db.exec('delete from temp.message_facts; insert into temp.message_facts select id, contact_id, conversation_id, channel, direction, created_at from main.messages')
  })()
}
const everything = (db: Database.Database): World => Object.fromEntries(known.map(t => [t, db.prepare(`select * from ${t}`).all() as Row[]]))

// ---- The same rules once more: slow, one row at a time, straight from the words of the plan ----

const OPEN = ['settings', 'tags', 'custom_fields', 'custom_values', 'calendars', 'google_calendars', 'google_events', 'workflows', 'workflow_versions', 'agents', 'knowledge', 'knowledge_chunks', 'mailboxes', 'blocklist', 'members', 'numbers', 'turns', 'sites', 'site_pages', 'site_files', 'site_versions', 'domains', 'forms']
const CLOSED = ['member_logins', 'sessions', 'links', 'sign_in_steps', 'sign_in_tries', 'audit', 'assign_log', 'forgotten', 'waiting_events', 'silenced', 'sync_log', 'sync_state', 'sync_conflicts', 'sync_files']
const WITH_CONTACT = ['contact_tags', 'contact_followers', 'conversations', 'messages', 'message_facts', 'workflow_people', 'workflow_runs', 'email_sends', 'form_answers']
/** Whether it was deleted, or goes with something that was. */
function gone(w: World, table: string, row: Row): boolean {
  const find = (t: string, id: unknown) => w[t].find(r => r.id === id), out = (id: unknown) => w.trash.some(t => t.id === id), deal = (id: unknown) => out(id) || out(find('opportunities', id)?.contact_id)
  const about = () => out(row.contact_id) || (row.contact_id === null && (out(row.company_id) || (row.company_id === null && deal(row.opportunity_id))))
  const type = (run: Row) => ABOUT_DEALS.includes(JSON.parse(run.trigger).type)
  switch (table) {
    case 'contacts': case 'companies': return out(row.id)
    case 'opportunities': return deal(row.id)
    case 'contact_tags': case 'contact_followers': case 'conversations': case 'messages': case 'message_facts': case 'calls': case 'appointments': case 'workflow_people': case 'ai_runs': case 'form_answers': return out(row.contact_id)
    case 'tasks': case 'notes': return about()
    case 'files': return about() || out(find('messages', row.message_id)?.contact_id)
    case 'activities': return about() || deal(row.opportunity_id)
    case 'workflow_runs': return out(row.contact_id) || (type(row) && deal(row.opportunity_id))
    case 'workflow_logs': return out(find('workflow_runs', row.run_id)?.contact_id)
    case 'conversation_marks': return out(find('conversations', row.conversation_id)?.contact_id)
    case 'approvals': return out(row.contact_id) || out(find('ai_runs', row.run_id)?.contact_id) || w.workflow_runs.some(r => JSON.parse(r.vars).state?.approvalId === row.id && type(r) && out(r.opportunity_id))
    case 'notifications': {
      const [, what, id] = /^\/(contacts|conversations|tasks|opportunities|calendar|forms)(?:\/.+&answer=|\/|\?\w+=)(.+)$/.exec(row.link ?? '') ?? []
      return what === 'contacts' ? out(id) : what === 'opportunities' ? deal(id) : !!what && out(find({ conversations: 'conversations', tasks: 'tasks', calendar: 'appointments', forms: 'form_answers' }[what]!, id)?.contact_id)
    }
  }
  return false
}
const sees = (w: World, e: Eyes, table: string, row: Row) => allowed(w, e, table, row) && !gone(w, table, row)
/** Whether it is theirs to see, deleted or not. This is what the door asks. */
function allowed(w: World, e: Eyes, table: string, row: Row): boolean {
  const all = e.sees === 'all', open = e.sees === 'open', me = e.id
  const find = (t: string, id: unknown) => w[t].find(r => r.id === id), find2 = (t: string, key: string) => w[t].find(r => r.key === key)
  const nobody = (v: unknown) => v === null
  /** Assigned to them or followed by them. "Theirs and unassigned" also has those of nobody. */
  const contact = (id: unknown, any = false): boolean => { const c = find('contacts', id); return !!c && (any || c.assigned_id === me || w.contact_followers.some(f => f.contact_id === id && f.member_id === me) || (open && nobody(c.assigned_id))) }
  const company = (id: unknown): boolean => {
    const c = find('companies', id), people = w.contacts.filter(p => p.company_id === id)
    return !!c && (c.assigned_id === me || people.some(p => contact(p.id)) || [...w.opportunities, ...w.tasks].some(r => r.company_id === id && r.assigned_id === me) || (open && nobody(c.assigned_id) && !people.length))
  }
  /** Whether this pipeline is for them, and whether something is about a deal in one that is not. */
  const board = (id: unknown): boolean => { const only = JSON.parse(find2('settings', 'pipeline_people')?.value ?? '{}')[id as string]; return !!e.admin || !only || only.includes(me) }
  const shut = () => !nobody(row.opportunity_id) && !!find('opportunities', row.opportunity_id) && !board(find('opportunities', row.opportunity_id)!.pipeline_id)
  const deal = (id: unknown): boolean => { const o = find('opportunities', id); return !!o && board(o.pipeline_id) && (o.assigned_id === me || contact(o.contact_id) || (open && nobody(o.assigned_id) && nobody(o.contact_id))) }
  const linked = () => (nobody(row.contact_id) ? row.member_id === me || (nobody(row.opportunity_id) ? company(row.company_id) : deal(row.opportunity_id)) : contact(row.contact_id))
  /** Nobody's, and not about somebody or something of a colleague. */
  const free = () => open && nobody(row.assigned_id) && nobody(row.contact_id) && (nobody(row.opportunity_id) || deal(row.opportunity_id))
  /** Asked AI themselves: a chat stays whole, the rest goes with the contact it is about. */
  const asked = (r?: Row) => r?.member_id === me && (nobody(r.contact_id) || r.kind === 'assistant')
  /** Only their own, and nobody who looks through them gets it. Before there was a team everything was the first person's. */
  const personal = (r: Row) => !e.guest && (r.member_id ?? 'owner') === me
  const chat = (r: Row) => r.kind === 'assistant' || (nobody(r.agent_id) && nobody(r.contact_id) && r.kind !== 'workflow')

  if (OPEN.includes(table)) return true
  if (CLOSED.includes(table)) return false
  if (table === 'trash') return !!e.admin || (row.member_id ?? 'owner') === me
  if (table === 'ai_threads' || table === 'notifications') return personal(row)
  if (table === 'conversation_marks') return !e.guest && row.member_id === me && contact(find('conversations', row.conversation_id)?.contact_id, all)
  if (['smart_lists', 'dashboards', 'templates'].includes(table)) return nobody(row.member_id) || (!e.guest && row.member_id === me)
  if (table === 'ai_runs' && chat(row) && !personal(row)) return false
  if (table === 'files' && row.folder === 'Ask AI' && !personal(row)) return false
  const run = table === 'approvals' ? find('ai_runs', row.run_id) : undefined
  if (run && chat(run) && !personal(run)) return false
  if (table === 'pipelines' || table === 'stages') return board(table === 'stages' ? row.pipeline_id : row.id)
  if (table === 'opportunities' && !board(row.pipeline_id)) return false
  if (['notes', 'activities', 'files'].includes(table) && shut()) return false
  if (table === 'tasks' && shut() && row.assigned_id !== me && row.member_id !== me) return false
  if (all) return true
  if (WITH_CONTACT.includes(table)) return contact(row.contact_id)
  switch (table) {
    case 'contacts': return contact(row.id)
    case 'companies': return company(row.id)
    case 'opportunities': return deal(row.id)
    case 'tasks': return row.assigned_id === me || row.member_id === me || contact(row.contact_id) || free()
    case 'appointments': return row.assigned_id === me || row.member_id === me || JSON.parse(row.with_ids).includes(me) || contact(row.contact_id) || free()
    case 'notes': case 'activities': return linked()
    case 'files': return linked() || ([row.contact_id, row.company_id, row.opportunity_id, row.message_id].every(nobody) && !['Lead exports', 'Form answers'].includes(row.folder))
    case 'calls': return contact(row.contact_id) || row.member_id === me
    case 'ai_runs': return contact(row.contact_id) || asked(row)
    case 'approvals': return contact(row.contact_id) || row.asked_id === me || asked(run)
    case 'workflow_logs': return contact(find('workflow_runs', row.run_id)?.contact_id)
    case 'email_events': return contact(w.email_sends.find(s => s.message_id === row.message_id)?.contact_id)
  }
  throw new Error(`Nobody decided who sees ${table}`)
}
/** What stands in a colleague's calendar is their own business, also for people who see everything. */
function shown(w: World, e: Eyes, table: string, row: Row): Row {
  if (table !== 'google_events') return row
  const box = w.mailboxes.find(m => m.id === w.google_calendars.find(g => g.id === (row.calendar_id ?? 'main/primary'))?.account_id)
  return box && (box.member_id === null || (!e.guest && box.member_id === e.id)) ? row : { ...row, title: 'Busy', link: null, attendees: '[]' }
}

/** Every pair of eyes there can be. */
const EYES: Eyes[] = PEOPLE.flatMap(id => (['all', 'open', 'own'] as Sees[]).flatMap(s => [{ id, sees: s }, { id, sees: s, guest: true as const }]))
const label = (e: Eyes) => `${e.id} ${e.sees}${e.guest ? ' through somebody else' : ''}${e.admin ? ' as an admin' : ''}`
const plainRows = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).sort()

/** Counting, adding up, joining, searching, in every form the CRM asks in. Run on the full database with eyes, and as it is on one that only holds what they see. */
const QUESTIONS = [
  'select count(*) n, sum(value_cents) v, max(rowid) > 0 r from opportunities',
  'select assigned_id, count(*) n from contacts group by assigned_id',
  'select c.id, count(m.id) n, max(m.body) b from contacts c left join messages m on m.contact_id = c.id group by c.id',
  'select k.id, c.first_name, c.email from calls k left join contacts c on c.id = k.contact_id',
  'select o.id, c.first_name, f.name from opportunities o left join contacts c on c.id = o.contact_id left join companies f on f.id = o.company_id',
  "select id from contacts where email like 'person%' order by email desc limit 3",
  "select exists (select 1 from contacts where first_name = 'Name 1') a, exists (select 1 from messages where body like '%1%') b, (select count(*) from ai_runs) c",
  'select f.id, (select count(*) from contacts c where c.company_id = f.id) people, (select count(*) from notes where company_id = f.id) notes from companies f',
  'select id from tasks where contact_id not in (select id from contacts where assigned_id is not null)',
  "select 'note' what, id from notes union all select 'task', id from tasks union select 'file', id from files",
  'with recent as (select contact_id, max(created_at) at from messages group by contact_id) select c.id, r.at from recent r join contacts c on c.id = r.contact_id',
  'with recursive n(i) as (select 1 union all select i + 1 from n where i < 3) select i, (select count(*) from contacts) people, (select count(*) from companies) firms from n',
  'select r.id, group_concat(l.id) logs from (select * from workflow_runs order by id) r left join workflow_logs l on l.run_id = r.id group by r.id',
  'select id, row_number() over (partition by contact_id order by id) n from message_facts',
  'select s.message_id, e.id from email_sends s join email_events e on e.message_id = s.message_id',
  'select t.name, count(*) n from contact_tags x join tags t on t.id = x.tag_id group by t.id',
  'select a.id, r.kind from approvals a left join ai_runs r on r.id = a.run_id',
  'select sum(cost_usd) spent, count(distinct thread_id) chats from ai_runs',
  'select title, link, attendees, calendar_id from google_events where busy',
  "select id from google_events where title like 'Title%'",
  '-- newest first; select * from settings\n  /* with a remark */ SELECT id FROM Contacts ORDER BY id',
  'WITH x AS (SELECT id FROM CONTACTS) SELECT count(*) n FROM x',
  'select "contacts"."id", "companies"."name" from "contacts" left join "companies" on "contacts"."company_id" = "companies"."id" where "contacts"."rowid" > 0',
  'select m.id from messages m indexed by messages_conversation where conversation_id in (select id from conversations)',
  'select count(*) n from sessions', 'select count(*) n from member_logins join members on 1', 'select value from settings where key = \'home_brief\'',
]

describe('random worlds', () => {
  /** `WORLDS=300 npx vitest run tests/eyes.test.ts` after changing a rule. */
  const WORLDS = Number(process.env.WORLDS ?? 10)
  let full: Database.Database, few: Database.Database
  /** The same question again and again: only read once by the database. */
  const kept = new Map<string, Database.Statement>(), once = (db: Database.Database, q: string) => { const key = `${db === full} ${q}`; if (!kept.has(key)) kept.set(key, db.prepare(q)); return kept.get(key)! }
  const ask = (q: string, list: string) => once(full, q).get(list)
  /** How often a row was there and somebody saw it, or did not. A rule nobody ever tried proves nothing. */
  const tried: Record<string, { yes: number; no: number }> = Object.fromEntries(known.map(t => [t, { yes: 0, no: 0 }]))
  beforeAll(() => { full = empty(true); few = empty(false) })

  it.each(Array.from({ length: WORLDS }, (_, i) => i + 1))('world %i: reading, counting and changing are the same as in the slow version', seed => {
    full.pragma('foreign_keys = OFF')
    for (const t of known) full.exec(`delete from ${t}`)
    full.pragma('foreign_keys = ON')
    fill(full, seed)
    const w = everything(full), d = dice(seed + 1000), put = putter(few)
    const threads = [...new Set(w.ai_runs.map(r => r.thread_id).filter(Boolean))] as string[]
    for (const e of [...EYES, { id: OWNER, sees: 'all', admin: true } as Eyes]) {
      few.transaction(() => { for (const t of known) { once(few, `delete from ${t}`).run(); for (const r of w[t]) if (sees(w, e, t, r)) put(t, shown(w, e, t, r)) } })()
      const off: string[] = [], same = (what: string, a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) off.push(`${what} as ${label(e)}: ${JSON.stringify(a)} instead of ${JSON.stringify(b)}`) }
      // Reading: every table, row by row and with every column.
      for (const t of known) {
        const columns = Object.keys(w[t][0] ?? {}).map(c => `"${c}"`).join()
        if (!columns) continue
        const q = `select ${columns} from ${t}`, count = `select count(*) from ${t}`
        same(q, plainRows(once(full, look(q, e)).all()), plainRows(once(few, q).all()))
        same(count, once(full, look(count, e)).pluck().get(), once(few, count).pluck().get())
      }
      // Counting and everything else one can ask.
      for (const q of QUESTIONS) same(q, plainRows(once(full, look(q, e)).all()), plainRows(once(few, q).all()))
      // Changing: an id by itself, for every row there is. A chat has no row of its own most of the time, it is known by what was asked in it.
      const chat = (id: string) => w.ai_runs.every(r => r.thread_id !== id || allowed(w, e, 'ai_runs', r)), wrong = new Set<string>(), fine: string[] = []
      for (const t of known) {
        if (typeof RULES[t] !== 'function' || !w[t].length || !('id' in w[t][0]) || t === 'message_facts') continue
        for (const r of w[t]) {
          // What was deleted has two rows with one id: itself, and the one that says so.
          const twin = t === 'trash' ? ['contacts', 'companies', 'opportunities'].map(x => [x, w[x].find(o => o.id === r.id)] as const).find(([, o]) => o) : undefined, aside = w.trash.find(o => o.id === r.id)
          const first = twin && !allowed(w, e, twin[0], twin[1]!) ? twin[0] : !allowed(w, e, t, r) ? t : aside && !allowed(w, e, 'trash', aside) ? 'trash' : null
          const yes = first === null && (t !== 'ai_threads' || chat(r.id)), found = hidden([r.id], e, ask)
          tried[t][yes ? 'yes' : 'no']++
          same(`changing ${t} ${r.id}`, found, yes ? null : t === 'ai_threads' && found ? found : first)
          if (yes) fine.push(r.id); else wrong.add(r.id)
        }
      }
      for (const id of threads) if (w.ai_threads.every(t => t.id !== id)) same(`changing the chat ${id}`, hidden([id], e, ask), chat(id) ? null : 'ai_runs')
      // Several at once, deep in a request: one wrong one is enough, wherever it stands.
      for (let i = 0; i < 6; i++) {
        const mix = Array.from({ length: 1 + d.upTo(6) }, () => (d.upTo(8) ? d.pick(fine) : d.maybe([...wrong], 0.9) ?? d.id())), body = { ids: mix.slice(1), more: [{ [d.id()]: { link: `/contacts/${mix[0]}?tab=files` } }] }
        same(`changing ${mix}`, hidden(idsIn(body), e, ask) !== null, mix.some(id => wrong.has(id)))
      }
      expect(off).toEqual([])
    }
  }, 60_000)
  it('tried every rule both ways', () => {
    // A tag, a follower or a mark has no id, so it is only read. Those were compared above.
    const never = Object.entries(tried).filter(([t]) => typeof RULES[t] === 'function' && !['contact_tags', 'contact_followers', 'conversation_marks', 'email_sends', 'message_facts'].includes(t)).filter(([, n]) => n.yes < 20 || n.no < 20)
    expect(never).toEqual([])
  })
})

describe('what got through in the first version', () => {
  let db: Database.Database
  const kim = (sees: Sees = 'own'): Eyes => ({ id: KIM, sees }), boss: Eyes = { id: OWNER, sees: 'all' }
  const as = (e: Eyes, q: string) => db.prepare(look(q, e)).pluck().all(), blocked = (e: Eyes, ...ids: unknown[]) => hidden(idsIn(ids), e, (q, list) => db.prepare(q).get(list))
  beforeAll(() => {
    db = empty(true)
    const put = putter(db)
    put('contacts', { id: 'ava', first_name: 'Ava', email: 'ava@example.com', assigned_id: SAM }); put('contacts', { id: 'ben', first_name: 'Ben', assigned_id: KIM })
    put('conversations', { id: 'talk', contact_id: 'ava' }); put('messages', { id: 'm1', conversation_id: 'talk', contact_id: 'ava' })
    put('calls', { id: 'picked-up', message_id: 'm1', contact_id: 'ava', member_id: KIM })
    // A chat of Sam's: a question, the same one asked again without its chat, its title and its summary.
    put('ai_runs', { id: 'asked', kind: 'assistant', thread_id: 'chat-of-sam', member_id: SAM }); put('ai_runs', { id: 'again', kind: 'assistant', member_id: SAM })
    put('ai_runs', { id: 'title', kind: 'other', member_id: SAM }); put('ai_runs', { id: 'sum', kind: 'summary', member_id: SAM }); put('approvals', { id: 'may-i', run_id: 'again', args: '{}' })
    put('ai_runs', { id: 'kims', kind: 'assistant', thread_id: 'chat-of-kim', member_id: KIM }); put('ai_runs', { id: 'old', kind: 'assistant', thread_id: 'from-before' })
    put('files', { id: 'leads', folder: 'Lead exports', member_id: SAM }); put('files', { id: 'shown', folder: 'Ask AI', member_id: SAM }); put('files', { id: 'price-list', folder: null, member_id: SAM })
    put('notifications', { id: 'news', member_id: KIM }); put('dashboards', { id: 'board', member_id: KIM })
    put('mailboxes', { id: 'box', email: 'kim@example.com', member_id: KIM }); put('google_calendars', { id: 'box/primary', account_id: 'box', calendar_id: 'primary' }); put('google_events', { id: 'ev', title: 'Doctor', calendar_id: 'box/primary' })
  })
  it('keeps a chat to whoever asked, also asked again, named and summed up, and also from the owner', () => {
    for (const e of [kim(), kim('open'), kim('all')]) expect(as(e, 'select id from ai_runs')).toEqual(['kims'])
    expect(as(boss, 'select id from ai_runs')).toEqual(['old'])
    for (const e of [kim('all'), boss]) { expect(as(e, 'select id from approvals')).toEqual([]); expect(blocked(e, 'may-i')).toBe('approvals') }
  })
  it('knows the id of a chat, although it is no id of a row', () => {
    for (const e of [kim(), kim('all'), boss]) expect(blocked(e, '/api/ai/threads/chat-of-sam')).toBe('ai_runs')
    expect(blocked(kim(), '/api/ai/threads/chat-of-kim')).toBeNull()
    expect(blocked(kim(), { threadId: 'a-new-chat' })).toBeNull()
  })
  it('knows it too for the minutes in which a deleted chat can be brought back', () => {
    const put = putter(db), id = '7d0c3b52-1111-4222-8333-944444444444'
    put('ai_runs', { id: 'thrown-away', kind: 'assistant', thread_id: `deleted:1770000000000:${id}`, member_id: SAM }); put('ai_runs', { id: 'kims-too', kind: 'assistant', thread_id: 'deleted:1770000000000:kims-old-chat', member_id: KIM })
    for (const e of [kim(), kim('all'), boss]) expect(blocked(e, `/api/ai/threads/${id}/restore`)).toBe('ai_runs')
    expect(blocked(kim(), '/api/ai/threads/kims-old-chat/restore')).toBeNull()
    db.exec("delete from ai_runs where thread_id like 'deleted:%'")
  })
  it('hides lists from lead platforms and what somebody showed Ask AI, but not the library', () => {
    expect(as(kim('open'), 'select id from files')).toEqual(['price-list'])
    expect(as(kim('all'), 'select id from files order by id')).toEqual(['leads', 'price-list'])
  })
  it('shows a call they picked up without saying who it was', () => {
    expect(db.prepare(look('select k.id, c.first_name name, c.email from calls k left join contacts c on c.id = k.contact_id', kim())).all()).toEqual([{ id: 'picked-up', name: null, email: null }])
    expect(blocked(kim(), 'picked-up')).toBeNull()
    expect(blocked(kim(), 'picked-up', 'ava')).toBe('contacts')
  })
  it('cannot be guessed at by searching, sorting or filtering', () => {
    for (const q of ["select count(*) from contacts where email like 'a%'", "select count(*) from contacts where first_name = 'Ava'", "select exists (select 1 from messages m join contacts c on c.id = m.contact_id where c.email = 'ava@example.com')"]) expect(as(kim(), q)).toEqual([0])
  })
  it('shows nothing personal to somebody who looks through them', () => {
    const guest: Eyes = { ...kim('all'), guest: true }
    for (const t of ['ai_runs', 'notifications', 'dashboards', 'ai_threads']) expect(as(guest, `select id from ${t}`), t).toEqual([])
    expect(as(guest, 'select title from google_events')).toEqual(['Busy'])
    expect(as(kim(), 'select title from google_events')).toEqual(['Doctor'])
    expect(as(boss, 'select title from google_events')).toEqual(['Busy'])
    expect(as(boss, "select id from google_events where title = 'Doctor'")).toEqual([])
  })
  it('keeps passwords, sessions and links out of every answer', () => {
    for (const t of CLOSED) for (const e of [boss, kim('all')]) expect(as(e, `select count(*) from ${t}`), t).toEqual([0])
  })
})

describe('what a second attack found', () => {
  let db: Database.Database
  const eyes = (sees: Sees): Eyes => ({ id: KIM, sees }), as = (sees: Sees, q: string) => db.prepare(look(q, eyes(sees))).pluck().all()
  beforeAll(() => {
    db = empty(true)
    const put = putter(db)
    // Kim knows one person at Acme. Sam has a deal with Acme, and one with Ava.
    put('companies', { id: 'acme' }); put('contacts', { id: 'ben', first_name: 'Ben', company_id: 'acme', assigned_id: KIM }); put('contacts', { id: 'ava', assigned_id: SAM })
    const stage = { pipeline_id: put('pipelines', { id: 'p' }), stage_id: put('stages', { id: 's', pipeline_id: 'p' }) }
    put('opportunities', { id: 'sams', ...stage, company_id: 'acme', assigned_id: SAM }); put('opportunities', { id: 'avas', ...stage, contact_id: 'ava' }); put('opportunities', { id: 'nobodys', ...stage })
    for (const t of ['notes', 'activities', 'files']) { put(t, { id: `${t}-deal`, company_id: 'acme', opportunity_id: 'sams' }); put(t, { id: `${t}-firm`, company_id: 'acme' }) }
    put('calendars', { id: 'cal', availability: '{}' })
    for (const deal of ['sams', 'avas', 'nobodys', null]) { put('tasks', { id: `task-${deal}`, opportunity_id: deal }); put('appointments', { id: `meeting-${deal}`, calendar_id: 'cal', opportunity_id: deal }) }
  })
  it("tells nothing of a colleague's deal through the company", () => {
    for (const s of ['own', 'open'] as const) { expect(as(s, 'select id from companies')).toEqual(['acme']); expect(as(s, "select id from opportunities where id = 'sams'")).toEqual([]); for (const t of ['notes', 'activities', 'files']) expect(as(s, `select id from ${t}`), t).toEqual([`${t}-firm`]) }
  })
  it("does not offer what nobody has on a colleague's deal", () => {
    expect(as('open', 'select id from tasks order by id')).toEqual(['task-nobodys', 'task-null'])
    expect(as('open', 'select id from appointments order by id')).toEqual(['meeting-nobodys', 'meeting-null'])
    expect(as('own', 'select id from tasks union all select id from appointments')).toEqual([])
  })
  it('takes what AI wrote about a contact along when the contact goes to somebody else, but leaves a chat whole', () => {
    const put = putter(db)
    put('ai_runs', { id: 'agent', kind: 'agent', contact_id: 'ben', member_id: KIM }); put('ai_runs', { id: 'chat', kind: 'assistant', thread_id: 'kims-chat', contact_id: 'ben', member_id: KIM }); put('ai_runs', { id: 'free', kind: 'agent', agent_id: put('agents', { id: 'bot' }), member_id: KIM })
    for (const run of ['agent', 'chat', 'free']) put('approvals', { id: `about-${run}`, run_id: run, args: '{}' })
    expect(as('own', 'select id from ai_runs order by id')).toEqual(['agent', 'chat', 'free'])
    db.exec(`update contacts set assigned_id = '${SAM}' where id = 'ben'`)
    expect(as('own', 'select id from ai_runs order by id')).toEqual(['chat', 'free'])
    expect(as('own', 'select id from approvals order by id')).toEqual(['about-chat', 'about-free'])
    expect(hidden(['kims-chat'], eyes('own'), (q, list) => db.prepare(q).get(list))).toBeNull()
    db.exec(`update contacts set assigned_id = '${KIM}' where id = 'ben'`)
  })
  it('filters however a question begins', () => {
    for (const q of ['with x as (select id from contacts) select id from x', 'with/* all */x as (select id from contacts) select id from x', 'with"x"as(select id from contacts)select id from x', 'with -- all\n x as (select id from contacts) select id from x', 'WITH RECURSIVE x(id) AS (select id from contacts) SELECT id FROM x', '/* a */ with\nrecursive\nx(id) as (select id from contacts) select id from x']) expect(as('own', q), q).toEqual(['ben'])
  })
})

describe('ids', () => {
  it('finds one wherever it stands', () => {
    const id = 'b1946ac9-2492-4d23-ab8f-0123456789ab'
    for (const v of [id, [id], { a: { b: [{ c: id }] } }, { [id]: 'won' }, `/contacts/${id}`, `/files/${id}/content?x=1#y`, `https://example.com/a/${id}`, ` ${id} `, `x,${id}`, `${id}, x`, JSON.parse(`{"id":"mine","id":"${id}"}`)]) expect(idsIn(v), JSON.stringify(v)).toContain(id)
    for (const v of [null, undefined, 5, true, {}, [], '', `Ask about ${id} please`, 'x'.repeat(65), 'a@example.com']) expect(idsIn(v), JSON.stringify(v)).not.toContain(id)
  })
  it('sees through an address that is written in another way', async () => {
    const id = 'b1946ac9-2492-4d23-ab8f-0123456789ab', app = new Hono(), d = dice(5)
    let door: string[] = []
    app.use('*', async (c, next) => { door = idsIn([c.req.path, c.req.query(), await c.req.json().catch(() => null)]); await next() })
    app.all('/contacts/:id/:more?', c => c.text(c.req.param('id')))
    for (let i = 0; i < 300; i++) {
      const odd = [...id].map(ch => (d.upTo(4) ? ch : `%${ch.charCodeAt(0).toString(16)[d.upTo(2) ? 'toUpperCase' : 'toLowerCase']()}`)).join('')
      const res = await app.request(`http://localhost/contacts/${odd}${d.pick(['', '/notes', '?a=1', '/x?b=%2F'])}`)
      expect(await res.text()).toBe(id)
      expect(door, odd).toContain(id)
    }
    // Whatever a request says its body is.
    for (const type of ['text/plain', 'application/json', '']) { await app.request('http://localhost/x', { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify({ contactId: id }) }); expect(door, type).toContain(id) }
  })
})

describe('questions', () => {
  const e: Eyes = { id: KIM, sees: 'own' }
  it('leaves everything that changes something as it is', () => {
    for (const q of ["update contacts set assigned_id = 'x'", 'insert into notes select * from notes', 'delete from tasks', 'replace into settings values (1)', 'pragma foreign_keys', 'begin', 'savepoint a', 'create temp table x as select * from contacts']) expect(look(q, e)).toBe(q)
  })
  it('changes nothing when everybody may see all of it', () => {
    expect(look('select * from tags', e)).toBe('select * from tags')
    expect(look('select * from contacts', { id: OWNER, sees: 'all' }, true)).toBe('select * from contacts')
    expect(look('select * from contacts', null, true)).toBe('select * from contacts')
  })
  it('keeps two people apart who ask the same', () => {
    const q = 'select id from contacts join ai_threads join google_events', texts = EYES.map(x => look(q, x))
    expect(new Set(texts.filter((_, i) => !EYES[i].guest)).size).toBe(EYES.length / 2)
    EYES.forEach((x, i) => { expect(look(q, x)).toBe(texts[i]); if (!x.guest) expect(texts[i]).not.toBe(look(q, { ...x, guest: true })) })
  })
  it('takes no person whose id could be part of a question', () => {
    for (const id of ["' or 1 = 1 --", '', 'a b', "x'", 'a'.repeat(65)]) { expect(() => look('select 1 from contacts', { id, sees: 'own' })).toThrow('Not the id of a person'); expect(() => hidden(['x'], { id, sees: 'own' }, () => null)).toThrow('Not the id of a person') }
  })
  it('understands what drizzle writes', () => {
    const db = empty(true), put = putter(db)
    put('contacts', { id: 'ava', assigned_id: SAM }); put('contacts', { id: 'ben', assigned_id: KIM })
    for (const c of ['ava', 'ben']) { put('conversations', { id: `t-${c}`, contact_id: c }); put('messages', { id: `m-${c}`, conversation_id: `t-${c}`, contact_id: c }) }
    const { contacts, conversations, messages } = schema, inner = schema.db.select({ id: contacts.id, n: sql<number>`count(*)`.as('n') }).from(contacts).leftJoin(messages, eq(messages.contactId, contacts.id)).groupBy(contacts.id).as('inner')
    const asked = [
      schema.db.select({ id: contacts.id }).from(contacts).innerJoin(conversations, eq(conversations.contactId, contacts.id)), schema.db.select({ id: inner.id, n: inner.n }).from(inner),
      schema.db.select({ id: messages.contactId }).from(messages).where(sql`exists (select 1 from ${contacts} where ${contacts.id} = ${messages.contactId})`).orderBy(sql`${messages}.rowid desc`),
      schema.db.select({ id: contacts.id }).from(contacts).union(schema.db.select({ id: messages.contactId }).from(messages)),
    ]
    for (const q of asked) { const { sql: text, params } = q.toSQL(); expect(db.prepare(look(text, e)).pluck().all(...params), text).toEqual(['ben']) }
  })
})

describe('tables', () => {
  it('has a rule for every table there is', () => {
    const tables = Object.values(schema).filter(t => is(t, SQLiteTable)).map(t => getTableName(t as SQLiteTable))
    expect(tables.filter(t => !RULES[t]), 'Decide in server/db/eyes.ts who sees it').toEqual([])
    expect(tables.filter(t => !(t in STAYS)), 'Decide in server/db/eyes.ts what it is deleted with').toEqual([])
    expect(Object.keys(RULES).filter(t => RULES[t] === 'open').sort()).toEqual([...OPEN].sort())
    expect(Object.keys(RULES).filter(t => RULES[t] === 'closed').sort()).toEqual([...CLOSED].sort())
  })
  it('shows every column of an event in the calendar', () => {
    const db = empty(true)
    expect(db.prepare(look('select * from google_events', { id: KIM, sees: 'all' })).columns().map(c => c.name).filter(n => n !== 'rowid').sort()).toEqual(columnsOf(db, 'google_events').map(c => c.name).sort())
  })
})
