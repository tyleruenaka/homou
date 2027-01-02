import { MACHINE, RESULT_SQL } from '../../shared/calls.ts'
import { INTEREST_LABELS, POSITIVE } from '../../shared/campaigns.ts'
import { ME } from '../../shared/conditions.ts'
import { companyFields, contactFields, opportunityFields, type FieldDef, type FieldSources } from '../../shared/fields.ts'
import type { Format, Measure, QueryField, Tone } from '../../shared/metrics.ts'
import type { ConditionGroup, CustomField } from '../../shared/types.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { STEPS, teamSteps, teamTriggers, TRIGGERS, wordingLetter, wordingsOf } from '../../shared/workflows.ts'
import { TOOLS } from '../ai/registry.ts'
import { agents, calendars, db, sqlite, workflows } from '../db/index.ts'
import { PERSON_STATUS } from '../workflows/status.ts'
import { listResults } from './call-results.ts'
import { creditRows, EMAIL_LISTS, removedMailboxes } from './email-report.ts'
import { listFields } from './fields.ts'
import { alone, lite, team } from './members.ts'
import { mailboxEmails } from './mailboxes.ts'
import { listPipelines } from './opportunities.ts'
import { sections } from './step-sections.ts'
import { listTags } from './tags.ts'

/**
 * Everything a report can count, and how each thing is read from the database. Questions only ever name what is in here,
 * so nothing a person or AI types becomes part of the SQL. The definitions are the same ones the overview report uses.
 */
export type Col = QueryField & {
  /** The value, as filters compare it. Money is in whole units here and dates are timestamps. */
  sql: string
  /** Money in cents, for adding up. */
  cents?: string
  /** What it is grouped by when two of them can have the same name. */
  key?: string
  /** Aliases from `joins` it needs. */
  join?: string[]
  /** One record can have several. `sql` is then a column of this table. */
  many?: { table: string; on: string }
  /** Only the day counts. Kept as "YYYY-MM-DD" or as a time on that day. */
  day?: boolean
  /** Capitals and spaces around it make no difference. */
  loose?: boolean
  /** The choices have an order of their own, such as stages. */
  ordered?: boolean
  /** The choices are listed as "Pipeline: Stage", and the part before the colon only matters when there are several. */
  nested?: boolean
  blank?: string
  link?: (key: string) => string
}
export type Metric = { key: string; label: string; help: string; better: 'up' | 'down' | null; measure: Omit<Measure, 'metric' | 'label'>; /** How things stood when the range ended, instead of what happened in it. */ asOfEnd?: boolean; /** For a rate whose part is not inside its whole, such as replies this week to emails of last week: the whole. */ against?: ConditionGroup; /** Over time, each person counts on the day it first happened in the range, so the days add up to the total. */ once?: boolean }
export type Source = {
  key: string
  label: string
  /** "contacts", inside a sentence. */
  noun: string
  description: string
  from: string | ((span: { start: number; end: number }, date: string) => string)
  joins: [alias: string, sql: string][]
  /** Always true for what is counted. */
  base?: string
  /** Also true, unless the question is about that field. */
  usual?: { field: string; sql: string }
  /** The same record can be in here more than once. `key` tells them apart, so it is only counted and added up once. Grouped by a field in `apart`, it is in more than one row. */
  record?: { key: string; apart: string[]; note: string }
  asOfEnd?: (end: number) => string
  date: string | null
  cols: Col[]
  metrics: Metric[]
  /** The field that says which teammate it counts for: who did it when it is work, and whose it is when it is a result. */
  mate: string
}

/** Text as a piece of SQL. */
export const quote = (text: string) => `'${text.replaceAll('\0', '').replaceAll("'", "''")}'`
type Options = { value: string; label: string }[]
const list = (all: Record<string, string>): Options => Object.entries(all).map(([value, label]) => ({ value, label }))
const GROUPS: Col['kind'][] = ['text', 'select', 'multiselect', 'member', 'checkbox', 'date', 'email', 'phone', 'url']
const LOOSE: Col['kind'][] = ['text', 'email', 'phone', 'url', 'longtext']

const col = (path: string, label: string, kind: Col['kind'], sql: string, extra: Partial<Col> = {}): Col => ({ path, label, kind, sql, group: GROUPS.includes(kind), number: kind === 'number' || kind === 'money', loose: LOOSE.includes(kind), ...(kind === 'money' ? { unit: 'money' as Format } : {}), ...extra })
const flag = (path: string, label: string, sql: string, extra: Partial<Col> = {}) => col(path, label, 'checkbox', sql, extra)
const amount = (path: string, label: string, sql: string, unit?: Format, extra: Partial<Col> = {}) => col(path, label, 'number', sql, { ...(unit ? { unit } : {}), ...extra })
const pick = (path: string, label: string, sql: string, options: Options, extra: Partial<Col> = {}) => col(path, label, 'select', sql, { options, ...extra })
const metric = (key: string, label: string, help: string, measure: Metric['measure'], extra: Partial<Metric> = {}): Metric => ({ key, label, help, better: 'up', measure, ...extra })
const only = (...conditions: [field: string, op: 'is' | 'is_true' | 'is_false' | 'includes_any' | 'includes_none' | 'lte', value?: unknown][]) => ({ match: 'all' as const, conditions: conditions.map(([field, op, value]) => ({ field, op, value })) })

// ---- Fields that other records share ----

function customCols({ customFields: all, team }: FieldSources, object: CustomField['object'], alias: string, join: string[]): Col[] {
  // A key with a quote in it cannot be named inside a JSON path.
  return all.filter(f => f.object === object && !f.key.includes('"')).map(f => ({ ...sqlOf(f), ...(f.folder ? { folder: f.folder } : {}) }))
  function sqlOf(f: CustomField): Col {
    const at = quote(`$."${f.key}"`), json = `json_extract(${alias}.custom, ${at})`, options = f.options.length ? { options: f.options.map(o => ({ value: o, label: o })) } : {}, path = `${object}.${f.key}`
    if (f.type === 'multiselect') return col(path, f.name, f.type, `j_${object}.value`, { ...options, join, loose: true, many: { table: `json_each(case json_type(${alias}.custom, ${at}) when 'array' then ${json} else json_array(${json}) end) j_${object}`, on: 'true' } })
    if (f.type === 'number' || f.type === 'money') { const n = `cast(nullif(${json}, '') as real)`; return col(path, f.name, f.type, n, { join, ...(f.type === 'money' ? { cents: `round(${n} * 100)` } : {}) }) }
    if (f.type === 'checkbox') return flag(path, f.name, `coalesce(${json}, 0)`, { join })
    if (f.type === 'date') return col(path, f.name, 'date', `nullif(${json}, '')`, { join, day: true })
    if (f.type === 'member') return col(path, f.name, 'member', `nullif(${json}, '')`, { options: peopleIn(team), join, blank: 'Nobody' })
    return col(path, f.name, f.type, `cast(${json} as text)`, { ...options, join, loose: true })
  }
}
/** Everybody who can be chosen, the way every other filter offers them. "me" is whoever looks. */
const peopleIn = (team: FieldSources['team']): Options => (team?.length ? [{ value: ME, label: 'Me' }, ...team.map(p => ({ value: p.id, label: p.status === 'left' ? `${p.name} (left)` : p.name }))] : [])
/** Who did it. What was done by hand before there was a team, or without a name, was the first person. */
export const DID = (column: string, byHand: string) => `iif(${byHand}, coalesce(${column}, '${FIRST_ID}'), ${column})`
export const HAND = (source: string) => `${source} in ('me', 'sync')`
/** The catalogue in shared/fields.ts says what a field is called. This says where it is. */
function shared(defs: FieldDef[], sql: Record<string, Partial<Col> & { sql: string }>, join: string[]): Col[] {
  return defs.filter(d => !d.mergeOnly && sql[d.path]).map(d => { const { sql: at, join: more = [], ...rest } = sql[d.path]; return col(d.path, d.label, d.kind as Col['kind'], at, { ...(d.options ? { options: d.options } : {}), ...rest, join: [...join, ...more] }) })
}

const PERSON = "coalesce(nullif(trim(c.first_name || ' ' || c.last_name), ''), c.email, c.phone, 'Unnamed')"
const dnd = (channel: string) => ({ sql: `coalesce(json_extract(c.dnd, '$.all') or json_extract(c.dnd, '$.${channel}'), 0)` })
/** `base`: the contact is what is being counted, so nothing has to be joined for it. */
function contactCols(s: FieldSources, base = false): Col[] {
  const join = base ? [] : ['c'], plain = (column: string, extra: Partial<Col> = {}) => ({ sql: `c.${column}`, ...extra })
  return [
    ...shared(contactFields(s), {
      'contact.name': { sql: PERSON, key: 'c.id', blank: 'No contact', link: id => `/contacts/${id}` }, 'contact.first_name': plain('first_name'), 'contact.last_name': plain('last_name'), 'contact.email': plain('email'), 'contact.phone': plain('phone'),
      'contact.company_name': { sql: 'co.name', key: 'co.id', join: ['co'], blank: 'No company', link: id => `/companies/${id}` }, 'contact.job_title': plain('job_title'), 'contact.type': plain('type', { loose: false }),
      'contact.tag_ids': { sql: 'ct.tag_id', many: { table: 'contact_tags ct', on: 'ct.contact_id = c.id' }, blank: 'No tags' }, 'contact.source': plain('source', { blank: 'No source' }), 'contact.website': plain('website'),
      'contact.address1': plain('address1'), 'contact.city': plain('city'), 'contact.state': plain('state'), 'contact.postal_code': plain('postal_code'), 'contact.country': plain('country'), 'contact.timezone': plain('timezone'),
      'contact.date_of_birth': plain('date_of_birth', { day: true }), 'contact.dnd_sms': dnd('sms'), 'contact.dnd_email': dnd('email'), 'contact.dnd_call': dnd('call'), 'contact.text_consent': { sql: "json_extract(c.custom, '$.text_consent')", blank: 'Never asked' }, 'contact.ai_call_consent': { sql: "json_extract(c.custom, '$.ai_call_consent')", blank: 'Never asked' }, 'contact.created_at': plain('created_at'), 'contact.last_activity_at': plain('last_activity_at'),
      'contact.last_inbound_at': { sql: 'cv.last_inbound_at', join: ['cv'] }, 'contact.last_outbound_at': { sql: 'cv.last_outbound_at', join: ['cv'] },
      'contact.assigned_id': plain('assigned_id', { blank: 'Unassigned' }), 'contact.open_opportunities': { sql: "(select count(*) from opportunities x where x.contact_id = c.id and x.status = 'open')" },
    }, join),
    ...customCols(s, 'contact', 'c', join),
  ]
}
function companyCols(s: FieldSources, base = false): Col[] {
  const join = base ? [] : ['c', 'co'], plain = (column: string, extra: Partial<Col> = {}) => ({ sql: `co.${column}`, ...extra })
  return [
    ...shared(companyFields(s), {
      'company.name': { sql: 'co.name', key: 'co.id', blank: 'No company', link: id => `/companies/${id}` }, 'company.website': plain('website'), 'company.phone': plain('phone'), 'company.email': plain('email'),
      'company.industry': plain('industry'), 'company.city': plain('city'), 'company.state': plain('state'), 'company.created_at': plain('created_at'), 'company.assigned_id': plain('assigned_id', { blank: 'Unassigned' }),
    }, join),
    ...customCols(s, 'company', 'co', join),
  ]
}
const STAGES_BEEN = `(select id deal, stage_id stage from opportunities
  union select opportunity_id, json_extract(meta, '$.from') from activities where type = 'stage_changed' and opportunity_id is not null
  union select opportunity_id, json_extract(meta, '$.to') from activities where type = 'stage_changed' and opportunity_id is not null)`
const DAY = '86400000.0'
function opportunityCols(s: FieldSources): Col[] {
  const plain = (column: string, extra: Partial<Col> = {}) => ({ sql: `o.${column}`, ...extra })
  const stage: Partial<Col> = { loose: false, ordered: true, nested: true, blank: 'No stage' }
  return [
    ...shared(opportunityFields(s), {
      'opportunity.name': { sql: 'o.name', key: 'o.id', blank: 'No opportunity', link: id => `/opportunities?open=${id}` }, 'opportunity.pipeline_id': plain('pipeline_id', { ordered: true }), 'opportunity.stage_id': plain('stage_id', stage), 'opportunity.status': plain('status'),
      'opportunity.value': { sql: 'o.value_cents / 100.0', cents: 'o.value_cents' }, 'opportunity.source': plain('source', { blank: 'No source' }), 'opportunity.expected_close_at': plain('expected_close_at', { day: true }),
      'opportunity.created_at': plain('created_at'), 'opportunity.stage_changed_at': plain('stage_changed_at'), 'opportunity.closed_at': plain('closed_at'), 'opportunity.lost_reason': plain('lost_reason', { blank: 'No reason given' }), 'opportunity.assigned_id': plain('assigned_id', { blank: 'Unassigned' }),
    }, []),
    pick('opportunity.stages_reached', 'Stages it has been in', 'sb.stage', opportunityFields(s).find(f => f.path === 'opportunity.stage_id')!.options!, { ...stage, many: { table: `${STAGES_BEEN} sb`, on: 'sb.deal = o.id' } }),
    col('opportunity.lead_source', 'Lead source', 'text', "coalesce(nullif(trim(o.source), ''), c.source)", { join: ['c'], blank: 'No source' }),
    amount('opportunity.days_in_stage', 'Days in this stage', `(cast(strftime('%s', 'now') as integer) * 1000 - o.stage_changed_at) / ${DAY}`, 'days'),
    amount('opportunity.days_to_close', 'Days until it was closed', `(o.closed_at - o.created_at) / ${DAY}`, 'days'),
    ...customCols(s, 'opportunity', 'o', []),
  ]
}

// ---- Replies ----

/** Neither a test nor an automation in practice, on table `r`. */
export const REAL_RUN = 'not r.test and r.workflow_id not in (select id from workflows where practice)'
/** Texts and emails that really went out or came in, on table `m`. */
export const WENT = "m.status in ('sent', 'delivered', 'received')"
/**
 * One row for each time somebody wrote by text or email and waited for an answer: when they first did, and when it came.
 * What automations send by themselves is not an answer, unless you said yes to them, and nobody waits after an out-of-office reply.
 * `said` lists the messages to look at.
 */
export const answers = (said: string) => `(
  with said as (
    select *, lag(direction) over (partition by conversation_id order by at, r) prev from (${said})
    where id not in (select json_extract(meta, '$.messageId') from all_activities where type in ('sms_sent', 'email_sent') and actor in ('workflow', 'campaign') and json_extract(meta, '$.messageId') is not null and json_extract(meta, '$.messageId') not in (select id from all_approvals))
      and not (direction = 'in' and 'message:' || id in (select ref from email_events where type = 'auto_reply' and ref is not null))
  ), turns as (select *, lead(at) over (partition by conversation_id order by at, r) answered_at, lead(source) over (partition by conversation_id order by at, r) answered_by, lead(wrote) over (partition by conversation_id order by at, r) answered_member from said where prev is null or prev <> direction)
  select conversation_id, contact_id, channel, at asked_at, answered_at, answered_by, answered_member from turns where direction = 'in')`
/** What somebody wrote in Gmail itself is only known by whose mailbox it was. */
const WROTE = "coalesce(member_id, iif(source = 'sync' and channel = 'email', (select b.member_id from mailboxes b where b.id = coalesce(m.mailbox_id, 'main')), null))"
/**
 * The short columns of every message, copied to memory. In the table itself they come after the text of the email, so counting
 * a hundred thousand of them would read through all of that text again for every chart. What went out or came in is in there for good,
 * also with somebody who was deleted since. all_message_facts counts those too, so the numbers of last month stay what they were.
 */
const FACTS = `select rowid r, id, conversation_id, contact_id, channel, direction, status, source, run_id, mailbox_id, workflow_id, simulated, created_at, ${WROTE} wrote from messages m where ${WENT} or contact_id not in (select id from trash)`
let factsAt = -1
/** Goes up with every row that is added, changed or deleted, by anyone. */
export const changes = () => sqlite.prepare('select total_changes()').pluck().get() as number
/** Called before anything about messages is counted. Copies them again only when something has changed. */
export function readyMessages() {
  if (changes() === factsAt) return
  sqlite.exec(`drop table if exists temp.message_facts; create temp table message_facts as ${FACTS}`)
  factsAt = changes()
}

// ---- The team ----

/** Who made a call, or picked it up. Nobody took one that was missed. */
export const CALLED = DID('k.member_id', "k.direction = 'out' or k.status = 'completed'")
/** An appointment without a person is from a time when there was only one, or of a type that is the first person's. */
export const HOST = `coalesce(ap.assigned_id, '${FIRST_ID}')`
/** What a teammate did and brought in, one row for each. What automations and agents sent in somebody's name is not that person's work. In two halves, because Cloudflare puts five together at the most. */
export const teamWork = ({ start, end }: { start: number; end: number }) => {
  const said = (channel: string) => `select '${channel}' what, ${DID('m.wrote', '1')} who, m.created_at at, null x, m.contact_id, m.id, m.conversation_id talk from all_message_facts m where m.channel = '${channel}' and m.direction = 'out' and ${HAND('m.source')} and ${WENT}`
  return `(select 'call' what, ${CALLED} who, k.started_at at, null x, k.contact_id, k.id, m.conversation_id talk from all_calls k left join all_messages m on m.id = k.message_id where (k.direction = 'out' or k.status = 'completed')
    union all ${said('sms')} union all ${said('email')}
    union all select * from (select 'answer', ${DID('rp.answered_member', '1')}, rp.answered_at, (rp.answered_at - rp.asked_at) / 60000.0, rp.contact_id, null, rp.conversation_id from ${asked(start, end)} rp where ${HAND('rp.answered_by')}
    union all select 'task', ${DID('t.assigned_id', '1')}, t.completed_at, null, t.contact_id, t.id, null from tasks t where t.completed_at is not null
    union all select 'meeting', ${HOST}, ap.start_at, null, ap.contact_id, ap.id, null from appointments ap where ap.status not in ('cancelled', 'invalid', 'no_show') and ap.start_at < cast(strftime('%s', 'now') as integer) * 1000
    union all select 'won', o.assigned_id, o.closed_at, o.value_cents, o.contact_id, o.id, null from opportunities o where o.status = 'won'))`
}
/** Everybody who wrote and waited. An answer can come long after the question, and what came before the range decides who was already waiting. */
export const asked = (start: number, end: number) => answers(`select r, id, conversation_id, contact_id, channel, direction, source, wrote, created_at at from all_message_facts m where channel in ('sms', 'email') and ${WENT} and created_at >= ${start - 90 * 86_400_000} and created_at < ${end}`)

// ---- The catalogue ----

/** Only for a status or a result. Elsewhere the same word may mean nothing good or bad. */
export const TONES: Record<string, Tone> = { completed: 'good', done: 'good', won: 'good', showed: 'good', answered: 'good', approved: 'good', replied: 'good', failed: 'bad', lost: 'bad', no_show: 'bad', missed: 'bad', denied: 'bad', bounced: 'bad', removed: 'off', cancelled: 'off', abandoned: 'off', skipped: 'off', expired: 'off', invalid: 'off', stopped: 'off' }
const WHO = { me: 'You', workflow: 'Automations', agent: 'AI agents', contact: 'Them', sync: 'You, outside the CRM' }
/** With a team "you" would be anybody. Which of them it was is a field of its own. */
const TEAM_WHO = { ...WHO, me: 'A teammate', sync: 'A teammate, outside the CRM' }
/** What waited for its turn in the sender is marked "campaign" inside, and comes from an automation like any other. */
const by = (column: string) => `iif(${column} = 'campaign', 'workflow', ${column})`
const MADE_BY = { me: 'You', workflow: 'Automations', agent: 'AI agents' }
const CHANNEL = list({ sms: 'Text', email: 'Email' })
const DIRECTION = list({ in: 'Received', out: 'Sent' })
export const EVENTS: Record<string, string> = { contact_created: 'Contact added', contact_updated: 'Contact changed', contact_merged: 'Contacts merged', contact_back: 'Back after being deleted', dnd: 'Do not disturb changed', company_created: 'Company added', company_updated: 'Company changed', assigned: 'Given to somebody', form_answer: 'Form filled in', opportunity_created: 'Opportunity added', opportunity_updated: 'Opportunity changed', opportunity_deleted: 'Opportunity deleted', stage_changed: 'Stage changed', status_changed: 'Won, lost or reopened', sms_sent: 'Text sent', sms_received: 'Text received', email_sent: 'Email sent', email_received: 'Email received', call: 'Call', note_created: 'Note added', task_created: 'Task added', task_completed: 'Task done', appointment_booked: 'Appointment booked', appointment_moved: 'Appointment moved', appointment_status: 'Appointment status changed', tag_added: 'Tag added', tag_removed: 'Tag removed', campaign_interest: 'Reply to an email labelled', website_message: 'Message from the website', text_consent: 'Agreed to texts or not', ai_call_consent: 'Agreed to AI calls or not' }
const CONTACT = (on: string): [string, string] => ['c', `left join contacts c on c.id = ${on}`]
const COMPANY: [string, string] = ['co', 'left join companies co on co.id = c.company_id']
const TALK: [string, string] = ['cv', 'left join conversations cv on cv.contact_id = c.id']
const people = (on: string) => [CONTACT(on), COMPANY, TALK]
/** What people do with an email: how many did, and their share of everyone contacted, or of everyone whose email counts it. The same way the stats of an automation count. */
const PEOPLE_DID: [key: string, label: string, rate: [key: string, label: string], what: string, happened: Parameters<typeof only>, counts?: [field: string, what: string]][] = [
  ['opened', 'Opened', ['open_rate', 'Open rate'], 'opened an email', [['email.event', 'is', 'open']], ['email.counts_opens', 'opens']], ['clicked', 'Clicked', ['click_rate', 'Click rate'], 'clicked a link', [['email.event', 'is', 'click']], ['email.counts_clicks', 'clicks']],
  ['replied', 'Replied', ['reply_rate', 'Reply rate'], 'wrote back, not counting automatic replies', [['email.event', 'is', 'reply']]], ['positive', 'Good replies', ['positive_rate', 'Good reply rate'], 'wrote back and are interested', [['email.event', 'is', 'reply'], ['email.positive', 'is_true']]],
  ['unsubscribed', 'Unsubscribed', ['unsubscribe_rate', 'Unsubscribe rate'], 'asked not to be emailed again', [['email.event', 'is', 'unsubscribe']]],
]

/** The names of what is set up right now go into the choices, so this is made anew for every report. */
export function sources(): Source[] {
  const nobodyElse = alone(), s: FieldSources = { customFields: listFields(), tags: listTags(), pipelines: listPipelines(), team: team().map(lite).map(p => (nobodyElse ? { ...p, name: p.name || 'You' } : p)) }
  const WHOSE = peopleIn(s.team), who = list(nobodyElse ? WHO : TEAM_WHO), madeBy = list(nobodyElse ? MADE_BY : { ...MADE_BY, me: 'A teammate' })
  const mate = (path: string, label: string, sql: string, blank = 'Nobody', join?: string[]): Col[] => (nobodyElse ? [] : [col(path, label, 'member', sql, { options: WHOSE, blank, ...(join ? { join } : {}) })])
  const flows = db.select({ id: workflows.id, name: workflows.name, draft: workflows.draft }).from(workflows).all()
  const named = (rows: { id: string; name: string }[]) => rows.map(r => ({ value: r.id, label: r.name }))
  const boxes = [...[...mailboxEmails()].map(([value, label]) => ({ value, label })), ...removedMailboxes().map(m => ({ value: m.id, label: m.email }))], MAILBOXES = boxes.some(b => b.value === 'main') ? boxes : [{ value: 'main', label: 'Main mailbox' }, ...boxes], WORKFLOWS = named(flows), AGENTS = named(db.select({ id: agents.id, name: agents.name }).from(agents).all())
  const toWorkflow = (id: string) => `/workflows/${id}`, toAgent = (id: string) => `/agents/${id}`
  // A step or wording only has a name together with what it is part of.
  const emailSteps: Options = [], wordings: Options = [], steps: Options = []
  for (const w of flows) {
    const { emails, texts, calls } = sections(w.draft), add = (to: Options, id: string, name: string) => to.push({ value: `${w.id}/${id}`, label: `${w.name}: ${name}` })
    for (const { step, name } of emails) {
      add(emailSteps, step.id, name)
      wordingsOf(step).forEach((v, n) => add(wordings, `${step.id}/${v.id}`, `${name}${wordingLetter(n)}${v.subject ? `, ${v.subject}` : ''}`))
    }
    for (const { step, name } of [...emails, ...texts, ...calls]) add(steps, step.id, name)
  }
  const contact = contactCols(s), company = companyCols(s), all = [...contact, ...company], did = (what: string) => only(['team.what', 'is', what])
  const deals = opportunityCols(s)

  return [
    ...(nobodyElse ? [] : [{
      key: 'team', label: 'Teammates', noun: 'things', mate: 'team.member_id', description: 'What each teammate did and brought in: calls, texts and emails by hand, answers, tasks, meetings, and what was won. Work counts for whoever did it, and what was won for whoever it is assigned to. Group it by team.member_id to compare people.', from: (span: { start: number; end: number }) => `${teamWork(span)} tw`, joins: people('tw.contact_id'), date: 'team.at',
      cols: [col('team.member_id', 'Teammate', 'member', 'tw.who', { options: WHOSE, blank: 'Unassigned' }), pick('team.what', 'What', 'tw.what', list({ call: 'Calls', sms: 'Texts', email: 'Emails', answer: 'Answers', task: 'Tasks done', meeting: 'Meetings', won: 'Won' })), col('team.at', 'Happened on', 'date', 'tw.at'), amount('team.minutes', 'Minutes until the answer', "iif(tw.what = 'answer', tw.x, null)", 'minutes'), col('team.value', 'Won value', 'money', "iif(tw.what = 'won', tw.x, null) / 100.0", { cents: "iif(tw.what = 'won', tw.x, null)" }), ...all],
      metrics: [
        metric('calls', 'Calls', 'Calls they made or picked up.', { op: 'count', where: did('call') }), metric('texts', 'Texts', 'Texts they wrote themselves. What automations and AI agents send is not in here.', { op: 'count', where: did('sms') }), metric('emails', 'Emails', 'Emails they wrote themselves. What automations and AI agents send is not in here.', { op: 'count', where: did('email') }),
        metric('answers', 'Answers', 'Times somebody wrote and they answered.', { op: 'count', where: did('answer') }), metric('reply_time', 'Usual reply time', 'From someone’s first unanswered text or email to the answer. Half of the answers were faster than this.', { op: 'median', field: 'team.minutes', where: did('answer') }, { better: 'down' }),
        metric('tasks', 'Tasks done', 'Their tasks that were ticked off.', { op: 'count', where: did('task') }), metric('meetings', 'Meetings', 'Meetings with them that took place. Cancelled ones and no-shows do not count.', { op: 'count', where: did('meeting') }),
        metric('won', 'Won', 'Opportunities assigned to them that were won.', { op: 'count', where: did('won') }), metric('won_value', 'Won value', 'What those opportunities are worth.', { op: 'sum', field: 'team.value', where: did('won') }),
      ],
    } satisfies Source]),
    {
      key: 'contacts', label: 'Contacts', noun: 'contacts', description: 'People, by when they were added. Cold leads only count when the report asks about the type.', from: 'contacts c', joins: [COMPANY, TALK], usual: { field: 'contact.type', sql: "c.type <> 'cold'" }, date: 'contact.created_at', cols: [...contactCols(s, true), ...companyCols(s).map(c => ({ ...c, join: ['co'] }))], mate: 'contact.assigned_id',
      metrics: [
        metric('contacts', 'New contacts', 'People added in the range, by you, an import, a sync or an automation.', { op: 'count' }),
        metric('customers', 'New customers', 'People added in the range who are customers now.', { op: 'count', where: only(['contact.type', 'is', 'customer']) }),
        metric('customer_rate', 'Became customers', 'Of the people added in the range, the share that are customers now.', { op: 'rate', where: only(['contact.type', 'is', 'customer']), of: only(['contact.type', 'includes_none', ['cold']]) }),
      ],
    },
    {
      key: 'companies', label: 'Companies', noun: 'companies', mate: 'company.assigned_id', description: 'Companies, by when they were added.', from: 'companies co', joins: [], date: 'company.created_at',
      cols: [...companyCols(s, true), amount('company.contacts', 'People there', '(select count(*) from contacts x where x.company_id = co.id)'), col('company.open_value', 'Open opportunities', 'money', '(select coalesce(sum(x.value_cents), 0) from opportunities x left join contacts y on y.id = x.contact_id where x.status = \'open\' and coalesce(x.company_id, y.company_id) = co.id) / 100.0', { cents: "(select coalesce(sum(x.value_cents), 0) from opportunities x left join contacts y on y.id = x.contact_id where x.status = 'open' and coalesce(x.company_id, y.company_id) = co.id)" })],
      metrics: [metric('companies', 'New companies', 'Companies added in the range.', { op: 'count' })],
    },
    {
      key: 'opportunities', label: 'Opportunities', noun: 'opportunities', mate: 'opportunity.assigned_id', description: 'Deals: what was added, won and lost, what is open, and how far they got. Won and lost numbers go by the day they were closed, new ones by the day they were added.',
      from: 'opportunities o', joins: [CONTACT('o.contact_id'), ['co', 'left join companies co on co.id = coalesce(o.company_id, c.company_id)'], TALK, ['st', 'left join stages st on st.id = o.stage_id']], date: 'opportunity.created_at',
      asOfEnd: end => `o.created_at < ${end} and (o.status = 'open' or o.closed_at >= ${end})`,
      cols: [...deals, col('opportunity.forecast', 'Forecast', 'money', 'o.value_cents * st.probability / 10000.0', { cents: 'o.value_cents * st.probability / 100.0', join: ['st'] }), ...all],
      metrics: [
        metric('new', 'New opportunities', 'Opportunities added in the range.', { op: 'count' }),
        metric('new_value', 'New value', 'The value of opportunities added in the range.', { op: 'sum', field: 'opportunity.value' }),
        metric('won', 'Won', 'Opportunities marked won in the range.', { op: 'count', where: only(['opportunity.status', 'is', 'won']), dateField: 'opportunity.closed_at' }),
        metric('won_value', 'Won value', 'The value of opportunities marked won in the range.', { op: 'sum', field: 'opportunity.value', where: only(['opportunity.status', 'is', 'won']), dateField: 'opportunity.closed_at' }),
        metric('lost', 'Lost', 'Opportunities marked lost in the range.', { op: 'count', where: only(['opportunity.status', 'is', 'lost']), dateField: 'opportunity.closed_at' }, { better: 'down' }),
        metric('win_rate', 'Win rate', 'Of the opportunities won or lost in the range, the share you won. Abandoned ones are left out.', { op: 'rate', where: only(['opportunity.status', 'is', 'won']), of: only(['opportunity.status', 'includes_any', ['won', 'lost']]), dateField: 'opportunity.closed_at' }),
        metric('average_won', 'Average won', 'The average value of opportunities won in the range.', { op: 'avg', field: 'opportunity.value', where: only(['opportunity.status', 'is', 'won']), dateField: 'opportunity.closed_at' }),
        metric('days_to_win', 'Time to win', 'The average time from adding an opportunity to marking it won.', { op: 'avg', field: 'opportunity.days_to_close', where: only(['opportunity.status', 'is', 'won']), dateField: 'opportunity.closed_at' }, { better: 'down' }),
        metric('open', 'Open opportunities', 'Opportunities that were still open when the range ended.', { op: 'count' }, { asOfEnd: true }),
        metric('open_value', 'Open pipeline', 'The value of every opportunity that was still open when the range ended.', { op: 'sum', field: 'opportunity.value' }, { asOfEnd: true }),
        metric('forecast', 'Forecast', 'Each open opportunity counts for its value times the chance of winning set on its stage.', { op: 'sum', field: 'opportunity.forecast' }, { asOfEnd: true }),
      ],
    },
    {
      key: 'stage_changes', label: 'Stage changes', noun: 'moves', mate: 'move.member_id', description: 'Every move of an opportunity from one stage to another, from its history.', from: 'activities a join opportunities o on o.id = a.opportunity_id', joins: [CONTACT('o.contact_id'), ['co', 'left join companies co on co.id = coalesce(o.company_id, c.company_id)'], TALK],
      base: "a.type = 'stage_changed'", date: 'move.at',
      cols: [col('move.at', 'Moved on', 'date', 'a.created_at'), ...(['from', 'to'] as const).map(k => pick(`move.${k}_stage`, k === 'from' ? 'From stage' : 'To stage', `json_extract(a.meta, '$.${k}')`, deals.find(d => d.path === 'opportunity.stage_id')!.options!, { ordered: true, nested: true, blank: 'Deleted stage' })), pick('move.by', 'Moved by', by('a.actor'), who), ...mate('move.member_id', 'Teammate who moved it', DID('a.member_id', HAND('a.actor'))), ...deals, ...all],
      metrics: [metric('moves', 'Moves', 'Times an opportunity moved to another stage.', { op: 'count' }), metric('opportunities_moved', 'Opportunities moved', 'Different opportunities that moved at least once.', { op: 'unique', field: 'opportunity.name' })],
    },
    {
      key: 'conversations', label: 'Conversations', noun: 'conversations', mate: 'contact.assigned_id', description: 'One per person: open or closed, unread, and who is waiting for an answer right now.', from: 'conversations cv', joins: [CONTACT('cv.contact_id'), COMPANY], base: 'cv.last_message_at is not null', date: 'conversation.created_at',
      cols: [
        col('conversation.created_at', 'Started on', 'date', 'cv.created_at'), col('conversation.last_message_at', 'Last message', 'date', 'cv.last_message_at'), pick('conversation.status', 'Status', 'cv.status', list({ open: 'Open', closed: 'Closed' })), flag('conversation.unread', 'Unread', 'cv.unread > 0'), flag('conversation.starred', 'Starred', 'cv.starred'),
        pick('conversation.last_channel', 'Last channel', 'cv.last_channel', list({ sms: 'Text', email: 'Email', call: 'Call' })),
        flag('conversation.needs_reply', 'Waiting for your reply', `(cv.status = 'open' and coalesce(cv.snoozed_until, 0) <= cast(strftime('%s', 'now') as integer) * 1000 and coalesce(cv.last_inbound_at, 0) > coalesce((select max(m.created_at) from messages m left join calls k on k.message_id = m.id where m.conversation_id = cv.id
          and (k.status = 'completed' or (m.direction = 'out' and m.channel in ('sms', 'email') and (m.source <> 'workflow' or m.id in (select id from approvals)) and m.status in ('sending', 'sent', 'delivered')))), 0))`),
        ...all.map(c => ({ ...c, join: c.join?.filter(j => j !== 'cv') })),
      ],
      metrics: [
        metric('conversations', 'New conversations', 'Conversations that started in the range.', { op: 'count' }),
        metric('needs_reply', 'Waiting for a reply', 'People whose last message has no answer yet, right now.', { op: 'count', where: only(['conversation.needs_reply', 'is_true']), dateField: 'any' }, { better: 'down' }),
        metric('open', 'Open conversations', 'Conversations that are open right now.', { op: 'count', where: only(['conversation.status', 'is', 'open']), dateField: 'any' }, { better: null }),
      ],
    },
    {
      key: 'messages', label: 'Messages', noun: 'messages', mate: 'message.member_id', description: 'Texts and emails that went out or came in, by hand or by themselves. Failed and scheduled ones only count when the report asks about their status. Calls are their own source.',
      from: 'all_message_facts m', joins: [...people('m.contact_id'), ['wr', 'left join all_workflow_runs wr on wr.id = m.run_id'], ['ar', 'left join all_ai_runs ar on ar.id = m.run_id']],
      base: "m.channel in ('sms', 'email')", usual: { field: 'message.status', sql: WENT }, date: 'message.at',
      cols: [
        col('message.at', 'Sent or received on', 'date', 'm.created_at'), pick('message.channel', 'Channel', 'm.channel', CHANNEL), pick('message.direction', 'Direction', 'm.direction', DIRECTION), pick('message.status', 'Status', 'm.status', list({ received: 'Received', sent: 'Sent', delivered: 'Delivered', failed: 'Failed', scheduled: 'Scheduled', queued: 'Waiting to go out', sending: 'Going out' })),
        pick('message.sent_by', 'Who sent it', by('m.source'), who), pick('message.workflow_id', 'Automation that sent it', 'coalesce(m.workflow_id, wr.workflow_id)', WORKFLOWS, { join: ['wr'], link: toWorkflow, blank: 'No automation' }), pick('message.agent_id', 'Agent that wrote it', 'ar.agent_id', AGENTS, { join: ['ar'], link: toAgent, blank: 'No agent' }),
        pick('message.mailbox_id', 'Mailbox', "case when m.channel = 'email' then coalesce(m.mailbox_id, 'main') end", MAILBOXES, { blank: 'Texts' }), flag('message.practice', 'Practice', 'm.simulated'), ...mate('message.member_id', 'Teammate', `iif(m.direction = 'in', c.assigned_id, ${DID('m.wrote', HAND('m.source'))})`, 'No teammate', ['c']), ...all,
      ],
      metrics: [
        metric('messages', 'Messages', 'Texts and emails sent and received.', { op: 'count' }, { better: null }),
        metric('received', 'Received', 'Texts and emails people sent you.', { op: 'count', where: only(['message.direction', 'is', 'in']) }),
        metric('sent', 'Sent', 'Texts and emails that went out, including automatic ones.', { op: 'count', where: only(['message.direction', 'is', 'out']) }),
        metric('people_heard_from', 'People who wrote', 'Different people who sent you at least one text or email.', { op: 'unique', field: 'contact.name', where: only(['message.direction', 'is', 'in']) }),
        metric('people_reached', 'People written to', 'Different people who got at least one text or email.', { op: 'unique', field: 'contact.name', where: only(['message.direction', 'is', 'out']) }),
        metric('failed', 'Failed', 'Texts and emails that could not be sent.', { op: 'count', where: only(['message.status', 'is', 'failed']) }, { better: 'down' }),
      ],
    },
    {
      key: 'replies', label: 'Reply times', noun: 'answers', mate: 'reply.member_id', description: 'One for each time somebody wrote and waited: how long until you or an agent answered. What automations send by themselves is not an answer.',
      from: ({ start, end }, date) => `${asked(start, date === 'reply.asked_at' ? 9e15 : end)} rp`, joins: people('rp.contact_id'), date: 'reply.answered_at',
      cols: [
        col('reply.answered_at', 'Answered on', 'date', 'rp.answered_at'), col('reply.asked_at', 'They wrote on', 'date', 'rp.asked_at'), amount('reply.minutes', 'Minutes until the answer', '(rp.answered_at - rp.asked_at) / 60000.0', 'minutes'), flag('reply.answered', 'Answered', 'rp.answered_at is not null'),
        pick('reply.channel', 'Channel', 'rp.channel', CHANNEL), pick('reply.answered_by', 'Who answered', by('rp.answered_by'), who, { blank: 'Nobody yet' }), ...mate('reply.member_id', 'Teammate who answered', DID('rp.answered_member', HAND('rp.answered_by')), 'No teammate'), ...all,
      ],
      metrics: [
        metric('reply_time', 'Usual reply time', 'From someone’s first unanswered text or email to your reply. Half of your replies were faster than this.', { op: 'median', field: 'reply.minutes' }, { better: 'down' }),
        metric('answers', 'Replies', 'Times somebody wrote and got an answer in the range.', { op: 'count' }),
        metric('within_hour', 'Answered within an hour', 'Of the people who wrote in the range, the share that had an answer within an hour.', { op: 'rate', where: only(['reply.minutes', 'lte', 60]), dateField: 'reply.asked_at' }),
        metric('unanswered', 'Never answered', 'Times somebody wrote in the range and has had no answer since.', { op: 'count', where: only(['reply.answered', 'is_false']), dateField: 'reply.asked_at' }, { better: 'down' }),
      ],
    },
    {
      key: 'calls', label: 'Calls', noun: 'calls', mate: 'call.member_id', description: 'Phone calls in both directions, with how they went and how long they took.', from: 'all_calls k', joins: people('k.contact_id'), date: 'call.at',
      cols: [
        col('call.at', 'Called on', 'date', 'k.started_at'), pick('call.direction', 'Direction', 'k.direction', list({ in: 'Incoming', out: 'Outgoing' })),
        pick('call.result', 'Picked up or not', `case when ${MACHINE} then 'no_answer' when k.status = 'completed' then 'answered' when k.status in ('ringing', 'in_progress') then 'going' when k.direction = 'in' then 'missed' else 'no_answer' end`, list({ answered: 'Answered', missed: 'Missed', no_answer: 'They did not answer', going: 'Going on now' })),
        flag('call.voicemail', 'Left a voicemail', "k.status = 'voicemail'"), pick('call.outcome', 'Call result', RESULT_SQL, named(listResults()), { blank: 'None picked' }), amount('call.seconds', 'Length', 'k.duration_sec', 'seconds'), ...mate('call.member_id', 'Teammate', `coalesce(${CALLED}, c.assigned_id)`, 'Nobody', ['c']), ...all,
      ],
      metrics: [
        metric('answered', 'Calls answered', 'Calls where you talked to someone, in either direction.', { op: 'count', where: only(['call.result', 'is', 'answered']) }),
        metric('missed', 'Calls missed', 'Incoming calls you did not pick up, including ones that went to voicemail.', { op: 'count', where: only(['call.result', 'is', 'missed']) }, { better: 'down' }),
        metric('answer_rate', 'Share answered', 'Calls where you talked to someone, as a share of those plus incoming calls you missed.', { op: 'rate', where: only(['call.result', 'is', 'answered']), of: only(['call.result', 'includes_any', ['answered', 'missed']]) }),
        metric('talk_time', 'Time on the phone', 'All answered calls added up.', { op: 'sum', field: 'call.seconds', where: only(['call.result', 'is', 'answered']) }),
        metric('average_call', 'Average call', 'How long an answered call takes on average.', { op: 'avg', field: 'call.seconds', where: only(['call.result', 'is', 'answered']) }, { better: null }),
        metric('calls', 'All calls', 'Every call, whether or not anybody answered.', { op: 'count' }),
      ],
    },
    {
      key: 'appointments', label: 'Appointments', noun: 'appointments', mate: 'appointment.assigned_id', description: 'Appointments by the day they take place. Invalid ones only count when the report asks about their status.', from: 'appointments ap', joins: people('ap.contact_id'), usual: { field: 'appointment.status', sql: "ap.status <> 'invalid'" }, date: 'appointment.start_time',
      cols: [
        col('appointment.start_time', 'Takes place on', 'date', 'ap.start_at'), col('appointment.booked_at', 'Booked on', 'date', 'ap.created_at'), pick('appointment.calendar_id', 'Calendar', 'ap.calendar_id', named(db.select({ id: calendars.id, name: calendars.name }).from(calendars).all())),
        pick('appointment.status', 'Status', 'ap.status', list({ unconfirmed: 'Not confirmed', confirmed: 'Confirmed', showed: 'Showed up', no_show: 'No-show', cancelled: 'Cancelled', invalid: 'Invalid' })), pick('appointment.booked_by', 'Booked by', 'ap.source', list({ me: nobodyElse ? 'You' : 'A teammate', workflow: 'Automations', agent: 'AI agents', google: 'Google Calendar', booking: 'Booking page' })),
        amount('appointment.minutes', 'Length', '(ap.end_at - ap.start_at) / 60000.0', 'minutes'), ...mate('appointment.assigned_id', 'Appointment with', HOST), ...all,
      ],
      metrics: [
        metric('appointments', 'Appointments', 'Appointments that take place in the range.', { op: 'count' }),
        metric('booked', 'Booked', 'Appointments that were made in the range, whenever they take place.', { op: 'count', dateField: 'appointment.booked_at' }),
        metric('showed', 'Showed up', 'Appointments marked as showed.', { op: 'count', where: only(['appointment.status', 'is', 'showed']) }),
        metric('no_show', 'No-shows', 'Appointments marked as no-show.', { op: 'count', where: only(['appointment.status', 'is', 'no_show']) }, { better: 'down' }),
        metric('cancelled', 'Cancelled', 'Appointments that were cancelled.', { op: 'count', where: only(['appointment.status', 'is', 'cancelled']) }, { better: 'down' }),
        metric('show_rate', 'Show rate', 'Of the appointments marked as showed or no-show, the share where they showed up.', { op: 'rate', where: only(['appointment.status', 'is', 'showed']), of: only(['appointment.status', 'includes_any', ['showed', 'no_show']]) }),
      ],
    },
    {
      key: 'tasks', label: 'Tasks', noun: 'tasks', mate: 'task.assigned_id', description: 'Tasks, added and done.', from: 'tasks t', joins: people('t.contact_id'), date: 'task.created_at',
      cols: [
        col('task.created_at', 'Added on', 'date', 't.created_at'), col('task.completed_at', 'Done on', 'date', 't.completed_at'), col('task.due_at', 'Due', 'date', 't.due_at'), pick('task.type', 'Type', 't.type', list({ todo: 'To do', call: 'Call', sms: 'Text', email: 'Email' })), pick('task.priority', 'Priority', 't.priority', list({ high: 'High', medium: 'Medium', low: 'Low', none: 'None' }), { ordered: true }),
        flag('task.done', 'Done', 't.completed_at is not null'), flag('task.overdue', 'Overdue', "(t.completed_at is null and coalesce(t.due_at, 9e15) < cast(strftime('%s', 'now') as integer) * 1000)"), pick('task.added_by', 'Added by', 't.source', madeBy), col('task.assigned_id', 'Task assigned to', 'member', DID('t.assigned_id', 't.completed_at is not null'), { options: WHOSE, blank: 'Unassigned' }), ...all,
      ],
      metrics: [
        metric('done', 'Tasks done', 'Tasks ticked off in the range.', { op: 'count', where: only(['task.done', 'is_true']), dateField: 'task.completed_at' }), metric('added', 'Tasks added', 'Tasks added in the range.', { op: 'count' }, { better: null }),
        metric('overdue', 'Overdue tasks', 'Open tasks that are past their time, right now.', { op: 'count', where: only(['task.overdue', 'is_true']), dateField: 'any' }, { better: 'down' }), metric('open', 'Open tasks', 'Tasks that are not done, right now.', { op: 'count', where: only(['task.done', 'is_false']), dateField: 'any' }, { better: 'down' }),
      ],
    },
    {
      key: 'notes', label: 'Notes', noun: 'notes', mate: 'note.member_id', description: 'Notes on contacts, companies and opportunities.', from: 'notes n', joins: people('n.contact_id'), date: 'note.created_at',
      cols: [col('note.created_at', 'Written on', 'date', 'n.created_at'), pick('note.by', 'Written by', 'n.source', madeBy), pick('note.about', 'About', "case when n.opportunity_id is not null then 'opportunity' when n.company_id is not null then 'company' when n.contact_id is not null then 'contact' end", list({ contact: 'A contact', company: 'A company', opportunity: 'An opportunity' })), flag('note.pinned', 'Pinned', 'n.pinned'), ...mate('note.member_id', 'Teammate who wrote it', DID('n.member_id', HAND('n.source'))), ...all],
      metrics: [metric('notes', 'Notes', 'Notes written in the range.', { op: 'count' })],
    },
    {
      key: 'workflow_runs', label: 'Automation runs', noun: 'runs', mate: 'contact.assigned_id', description: 'Each time an automation started for someone, and how it ended. Tests and practice are left out.', from: 'workflow_runs r', joins: people('r.contact_id'), base: REAL_RUN, date: 'run.started_at',
      cols: [
        col('run.started_at', 'Started on', 'date', 'r.created_at'), col('run.finished_at', 'Finished on', 'date', 'r.finished_at'), pick('run.workflow_id', 'Automation', 'r.workflow_id', WORKFLOWS, { link: toWorkflow }), pick('run.status', 'Status', 'r.status', list({ active: 'Working', waiting: 'Waiting', completed: 'Finished', removed: 'Taken out', failed: 'Failed' })),
        pick('run.started_by', 'What started it', "json_extract(r.trigger, '$.type')", [...[...TRIGGERS, ...teamTriggers(!nobodyElse)].map(t => ({ value: t.type, label: t.label })), { value: 'workflow', label: 'Another automation' }], { blank: 'By hand' }), amount('run.minutes', 'Time it took', '(r.finished_at - r.created_at) / 60000.0', 'minutes'), ...all,
      ],
      metrics: [
        metric('runs', 'Automation runs', 'Times an automation started for someone.', { op: 'count' }), metric('people', 'People in automations', 'Different people an automation started for.', { op: 'unique', field: 'contact.name' }),
        metric('finished', 'Finished', 'Runs that got to the end.', { op: 'count', where: only(['run.status', 'is', 'completed']) }), metric('failed', 'Failed runs', 'Runs that stopped because a step went wrong.', { op: 'count', where: only(['run.status', 'is', 'failed']) }, { better: 'down' }),
        metric('failure_rate', 'Share that failed', 'Of the runs that started, the share that stopped because a step went wrong.', { op: 'rate', where: only(['run.status', 'is', 'failed']) }, { better: 'down' }),
        metric('going', 'Going now', 'Runs that are working or waiting right now.', { op: 'count', where: only(['run.status', 'includes_any', ['active', 'waiting']]), dateField: 'any' }, { better: null }),
      ],
    },
    {
      key: 'workflow_steps', label: 'Automation steps', noun: 'steps', mate: 'contact.assigned_id', description: 'Every action an automation did for someone: which step, and whether it was done, skipped, waited or failed. Tests and practice are left out.', from: 'workflow_logs l join workflow_runs r on r.id = l.run_id', joins: [['w', 'left join workflows w on w.id = l.workflow_id'], ...people('r.contact_id')], base: REAL_RUN, date: 'step.at',
      cols: [
        col('step.at', 'Done on', 'date', 'l.created_at'), pick('step.workflow_id', 'Automation', 'l.workflow_id', WORKFLOWS, { link: toWorkflow }), col('step.name', 'Step', 'text', "coalesce(w.name, 'Deleted automation') || ': ' || l.name", { key: "l.workflow_id || '/' || l.step_id", join: ['w'], nested: true, link: key => `/workflows/${key.replace('/', '?tab=people&at=')}` }),
        pick('step.type', 'Kind of step', 'l.type', [...STEPS, ...teamSteps(!nobodyElse)].map(x => ({ value: x.type, label: x.label }))), pick('step.status', 'Status', 'l.status', list({ done: 'Done', waiting: 'Waited', skipped: 'Skipped', failed: 'Failed' })), col('step.detail', 'What happened', 'text', 'l.detail', { blank: 'Nothing noted' }), ...all,
      ],
      metrics: [
        metric('done', 'Steps done', 'Steps that were carried out.', { op: 'count', where: only(['step.status', 'is', 'done']) }), metric('failed', 'Steps failed', 'Steps that went wrong.', { op: 'count', where: only(['step.status', 'is', 'failed']) }, { better: 'down' }),
        metric('failure_rate', 'Share that failed', 'Of the steps that were carried out or went wrong, the share that went wrong.', { op: 'rate', where: only(['step.status', 'is', 'failed']), of: only(['step.status', 'includes_any', ['done', 'failed']]) }, { better: 'down' }),
        metric('waiting', 'Waits', 'Times someone had to wait at a step.', { op: 'count', where: only(['step.status', 'is', 'waiting']) }, { better: null }), metric('skipped', 'Skipped', 'Steps that were passed over.', { op: 'count', where: only(['step.status', 'is', 'skipped']) }, { better: null }),
      ],
    },
    {
      key: 'emails', label: 'Tracked emails', noun: 'emails', mate: 'email.member_id', description: 'Emails from automations or written by hand that really went out, and what people did with them. The ready-made numbers count people, except for sent and bounced, and go by the day something happened: a reply today counts today, whenever the email went out. Opens and clicks are only known where tracking is on.',
      from: `(select 'sent' type, s.sent_at at, s.* from email_sends s where s.sent_at > 0 and not s.practice union all select e.type, e.at, s.* from email_events e join email_sends s on s.message_id = e.message_id where not e.machine and s.sent_at > 0 and not s.practice) es`,
      joins: people('es.contact_id'), usual: { field: 'email.event', sql: "es.type = 'sent'" }, date: 'email.at',
      cols: [
        col('email.at', 'Happened on', 'date', 'es.at'), col('email.sent_at', 'Sent on', 'date', 'es.sent_at'), pick('email.event', 'What happened', 'es.type', list({ sent: 'Sent', open: 'Opened', click: 'Clicked', reply: 'Replied', auto_reply: 'Automatic reply', bounce: 'Bounced', unsubscribe: 'Unsubscribed' })),
        col('email.person', 'Person', 'text', 'coalesce(es.contact_id, es.message_id)', { group: false, loose: false }), col('email.id', 'Email', 'text', 'es.message_id', { group: false, loose: false }),
        pick('email.kind', 'Sent from', `case when es.workflow_id is null then 'hand' when es.workflow_id not in (select id from workflows) then 'gone' when es.workflow_id in ${EMAIL_LISTS} then 'campaign' else 'workflow' end`, list({ campaign: 'To a list', workflow: 'From a trigger', hand: 'By hand', gone: 'A deleted automation' })),
        pick('email.workflow_id', 'Automation', 'es.workflow_id', WORKFLOWS, { link: toWorkflow, blank: 'No automation' }),
        pick('email.step', 'Step', "es.workflow_id || '/' || es.step_id", emailSteps, { ordered: true, nested: true, blank: 'No step' }), pick('email.wording', 'Wording', "es.workflow_id || '/' || es.step_id || '/' || coalesce(es.variant_id, 'a')", wordings, { ordered: true, nested: true, blank: 'No wording' }),
        pick('email.mailbox_id', 'Mailbox', "coalesce(es.mailbox_id, 'main')", MAILBOXES), flag('email.counts_opens', 'Tracks opens', 'es.tracks_opens'), flag('email.counts_clicks', 'Tracks clicks', 'es.tracks_clicks'), flag('email.opened', 'Was opened', 'es.opened_at is not null'), flag('email.clicked', 'Was clicked', 'es.clicked_at is not null'), flag('email.replied', 'Got a reply', 'es.replied_at is not null'),
        flag('email.positive', 'Got a good reply', 'es.positive'), flag('email.bounced', 'Bounced', 'es.bounced_at is not null'), flag('email.unsubscribed', 'Led to unsubscribing', 'es.unsubscribed_at is not null'), amount('email.minutes_to_reply', 'Time until the reply', '(es.replied_at - es.sent_at) / 60000.0', 'minutes'), ...mate('email.member_id', 'Teammate it went out from', DID('es.member_id', 'es.workflow_id is null'), 'No teammate'), ...all,
      ],
      metrics: [
        metric('contacted', 'People contacted', 'Different people who got at least one email.', { op: 'unique', field: 'email.person', where: only(['email.event', 'is', 'sent']) }, { once: true }), metric('sent', 'Emails sent', 'Emails that went out.', { op: 'count', where: only(['email.event', 'is', 'sent']) }),
        ...PEOPLE_DID.map(([key, label, , what, happened]) => metric(key, label, `Different people who ${what}.`, { op: 'unique', field: 'email.person', where: only(...happened) }, { once: true, ...(key === 'unsubscribed' ? { better: 'down' } : {}) })),
        metric('bounced', 'Bounced', 'Emails that bounced because they could not be delivered.', { op: 'unique', field: 'email.id', where: only(['email.event', 'is', 'bounce']) }, { better: 'down', once: true }),
        ...PEOPLE_DID.map(([key, , [rate, label], what, happened, counts]) => metric(rate, label, `People who ${what}, as a share of the people ${counts ? `who got an email that tracks ${counts[1]}` : 'contacted'}.`, { op: 'rate', field: 'email.person', where: only(...happened) }, { against: only(['email.event', 'is', 'sent'], ...(counts ? [[counts[0], 'is_true'] as [string, 'is_true']] : [])), ...(key === 'unsubscribed' ? { better: 'down' } : {}) })),
        metric('bounce_rate', 'Bounce rate', 'Emails that bounced, as a share of the emails sent.', { op: 'rate', field: 'email.id', where: only(['email.event', 'is', 'bounce']) }, { better: 'down', against: only(['email.event', 'is', 'sent']) }),
      ],
    },
    {
      key: 'automation_people', label: 'People in automations', noun: 'people', mate: 'contact.assigned_id', description: 'Everyone who was put into an automation, where they are in it and what they replied. Automations in practice are left out.', from: 'workflow_people p join workflows k on k.id = p.workflow_id left join workflow_runs r on r.id = p.run_id', joins: people('p.contact_id'), base: 'not k.practice', date: 'person.added_at',
      cols: [
        col('person.added_at', 'Added on', 'date', 'p.created_at'), col('person.started_at', 'Started on', 'date', 'p.started_at'), col('person.last_sent_at', 'Last emailed on', 'date', 'p.last_email_at'), col('person.first_replied_at', 'First replied on', 'date', 'p.first_answer_at'), col('person.replied_at', 'Last replied on', 'date', 'p.last_answer_at'), col('person.interest_at', 'Reply labelled on', 'date', 'p.interest_at'), pick('person.workflow_id', 'Automation', 'p.workflow_id', WORKFLOWS, { link: toWorkflow }), flag('person.list', 'Email campaign', `p.workflow_id in ${EMAIL_LISTS}`),
        pick('person.status', 'Status', PERSON_STATUS, list({ waiting: 'Waiting', active: 'In the middle', paused: 'Paused', replied: 'Replied', done: 'Finished', bounced: 'Bounced', unsubscribed: 'Unsubscribed', stopped: 'Stopped', failed: 'Failed' })), pick('person.interest', 'Their reply', 'p.interest', list(INTEREST_LABELS), { blank: 'No reply sorted yet' }), pick('person.mailbox_id', 'Mailbox', 'p.mailbox_id', MAILBOXES, { blank: 'None yet' }), col('person.reason', 'Why it is over', 'text', 'coalesce(p.left_out, p.paused_reason, r.reason)', { blank: 'Not over' }), ...all,
      ],
      metrics: [
        metric('people', 'People added', 'People put into an automation in the range.', { op: 'count' }), metric('started', 'People who started', 'Different people an automation started for, by the day it first did.', { op: 'unique', field: 'contact.name', dateField: 'person.started_at' }, { once: true }),
        metric('answered', 'Replied', 'Different people who wrote back, texted back, called, or picked up a call that an automation asked for. By the day of the first time.', { op: 'unique', field: 'contact.name', dateField: 'person.first_replied_at' }, { once: true }),
        metric('interested', 'Interested', 'Different people who are interested, want to meet or have a question. By the day of the label.', { op: 'unique', field: 'contact.name', where: only(['person.interest', 'includes_any', POSITIVE]), dateField: 'person.interest_at' }, { once: true }),
        metric('waiting', 'Waiting', 'People nothing has reached yet, right now.', { op: 'count', where: only(['person.status', 'is', 'waiting']), dateField: 'any' }, { better: null }),
      ],
    },
    {
      key: 'automation_results', label: 'Results of automations', noun: 'results', mate: 'contact.assigned_id', description: 'Opportunities, meetings and wins that came from automations. Each belongs to the last one that emailed, texted or reached that person by phone before, for 90 days after it first did, the same as in its own numbers. Automations that email a list are only compared with each other, and all the others among themselves, so something can count for one of each, but never twice in a total. The numbers count people, the values add up every opportunity.',
      from: `${creditRows(0)} cr join workflows k on k.id = cr.workflow_id`, joins: people('cr.contact_id'), date: 'result.at',
      record: { key: 'cr.id', apart: ['result.workflow_id', 'result.list', 'result.channel', 'result.step', 'result.wording', 'result.mailbox_id'], note: 'Something can count for an automation that emails a list and for another one, so the rows can add up to more than the total.' },
      cols: [
        col('result.at', 'Added or booked on', 'date', 'cr.at'), col('result.won_at', 'Won on', 'date', 'case when cr.won then cr.won_at end'), pick('result.kind', 'What came of it', 'cr.kind', list({ opportunity: 'Opportunity', meeting: 'Meeting' })), flag('result.won', 'Won', 'cr.won'),
        col('result.value', 'Value', 'money', 'cr.cents / 100.0', { cents: 'cr.cents' }), col('result.person', 'Person', 'text', 'cr.contact_id', { group: false, loose: false }), pick('result.workflow_id', 'Automation', 'cr.workflow_id', WORKFLOWS, { link: toWorkflow }), flag('result.list', 'Email campaign', 'cr.list'),
        pick('result.channel', 'What reached them', 'cr.channel', list({ email: 'Email', text: 'Text', call: 'Call' })),
        pick('result.step', 'Step', "cr.workflow_id || '/' || cr.step_id", steps, { ordered: true, nested: true, blank: 'No step' }), pick('result.wording', 'Wording', "case when cr.channel = 'email' then cr.workflow_id || '/' || cr.step_id || '/' || coalesce(cr.variant_id, 'a') end", wordings, { ordered: true, nested: true, blank: 'No wording' }), pick('result.mailbox_id', 'Mailbox', "case when cr.channel = 'email' then coalesce(cr.mailbox_id, 'main') end", MAILBOXES, { blank: 'Texts and calls' }), ...all,
      ],
      metrics: [
        metric('opportunities', 'Opportunities from automations', 'People with an opportunity that was added after an automation reached them.', { op: 'unique', field: 'result.person', where: only(['result.kind', 'is', 'opportunity']) }, { once: true }),
        metric('opportunity_value', 'Value from automations', 'What those opportunities are worth.', { op: 'sum', field: 'result.value', where: only(['result.kind', 'is', 'opportunity']) }),
        metric('meetings', 'Meetings from automations', 'People who booked a meeting after an automation reached them. Cancelled ones do not count.', { op: 'unique', field: 'result.person', where: only(['result.kind', 'is', 'meeting']) }, { once: true }),
        metric('won', 'Won from automations', 'People whose opportunity was won, by the day it was won.', { op: 'unique', field: 'result.person', where: only(['result.won', 'is_true']), dateField: 'result.won_at' }, { once: true }),
        metric('won_value', 'Won value from automations', 'What the opportunities that were won are worth.', { op: 'sum', field: 'result.value', where: only(['result.won', 'is_true']), dateField: 'result.won_at' }),
      ],
    },
    {
      key: 'ai_runs', label: 'AI runs', noun: 'runs', mate: 'ai.member_id', description: 'Every time AI worked: agents, Ask AI, suggested replies and steps of automations, with what it cost.', from: 'all_ai_runs ar', joins: people('ar.contact_id'), date: 'ai.at',
      cols: [
        col('ai.at', 'Started on', 'date', 'ar.created_at'), pick('ai.kind', 'Kind', 'ar.kind', list({ agent: 'Agents', assistant: 'Ask AI', workflow: 'Steps of automations', reply: 'Suggested replies', brief: 'Contact briefs', summary: 'Call summaries', other: 'Other' })), pick('ai.agent_id', 'Agent', 'ar.agent_id', AGENTS, { link: toAgent, blank: 'No agent' }),
        pick('ai.status', 'Status', 'ar.status', list({ running: 'Working', needs_approval: 'Waiting for your yes', done: 'Done', failed: 'Failed', skipped: 'Skipped' })), col('ai.model', 'Model', 'text', 'ar.model'), amount('ai.cost', 'Cost', 'ar.cost_usd', 'usd'), amount('ai.value', 'Worth at API prices', 'ar.value_usd', 'usd'),
        amount('ai.tokens', 'Tokens', 'ar.input_tokens + ar.output_tokens'), amount('ai.seconds', 'Time it took', '(ar.finished_at - ar.created_at) / 1000.0', 'seconds'), ...mate('ai.member_id', 'Teammate it worked for', `coalesce(ar.member_id, '${FIRST_ID}')`), ...all,
      ],
      metrics: [
        metric('runs', 'AI runs', 'Every time AI wrote, answered or worked something out for you.', { op: 'count' }), metric('agent_runs', 'Agent runs', 'Times one of your agents went to work.', { op: 'count', where: only(['ai.kind', 'is', 'agent']) }),
        metric('people', 'People helped', 'Different people the AI worked on something for.', { op: 'unique', field: 'contact.name' }), metric('cost', 'AI cost', 'What the runs cost on your API key. What runs on a plan you already pay for is not counted.', { op: 'sum', field: 'ai.cost' }, { better: 'down' }),
        metric('value', 'Worth at API prices', 'What the runs would cost at API prices, also while a plan you already pay for covers them.', { op: 'sum', field: 'ai.value' }, { better: null }), metric('failed', 'Failed', 'Runs that ended in a problem.', { op: 'count', where: only(['ai.status', 'is', 'failed']) }, { better: 'down' }),
      ],
    },
    {
      key: 'approvals', label: 'Approvals', noun: 'requests', mate: 'approval.decided_id', description: 'What AI asked you to approve, and what you said.', from: 'approvals q', joins: people('q.contact_id'), date: 'approval.asked_at',
      cols: [
        col('approval.asked_at', 'Asked on', 'date', 'q.created_at'), col('approval.decided_at', 'Answered on', 'date', 'q.decided_at'), pick('approval.status', 'Your answer', 'q.status', list({ pending: 'Waiting for you', approved: 'Approved', denied: 'Denied', failed: 'Approved, but failed', expired: 'Too late' })),
        pick('approval.action', 'What it wanted to do', 'q.tool', TOOLS.map(t => ({ value: t.name, label: t.label }))), pick('approval.agent_id', 'Agent', 'q.agent_id', AGENTS, { link: toAgent, blank: 'No agent' }), amount('approval.minutes', 'Time until your answer', '(q.decided_at - q.created_at) / 60000.0', 'minutes'), ...mate('approval.decided_id', 'Teammate who answered', DID('q.decided_id', "q.status in ('approved', 'denied', 'failed')"), 'Nobody yet'), ...all,
      ],
      metrics: [
        metric('asked', 'Approvals asked', 'Times AI asked for your yes.', { op: 'count' }, { better: null }), metric('approved', 'Approved', 'Requests you said yes to.', { op: 'count', where: only(['approval.status', 'includes_any', ['approved', 'failed']]) }), metric('denied', 'Denied', 'Requests you said no to.', { op: 'count', where: only(['approval.status', 'is', 'denied']) }, { better: 'down' }),
        metric('approval_rate', 'Share approved', 'Of the requests you answered, the share you said yes to.', { op: 'rate', where: only(['approval.status', 'includes_any', ['approved', 'failed']]), of: only(['approval.status', 'includes_any', ['approved', 'failed', 'denied']]) }),
        metric('pending', 'Waiting for you', 'Requests that have no answer yet, right now.', { op: 'count', where: only(['approval.status', 'is', 'pending']), dateField: 'any' }, { better: 'down' }),
      ],
    },
    {
      key: 'files', label: 'Files', noun: 'files', mate: 'file.member_id', description: 'Files in the CRM, including attachments.', from: 'files f', joins: people('f.contact_id'), date: 'file.added_at',
      cols: [
        col('file.added_at', 'Added on', 'date', 'f.created_at'), pick('file.kind', 'Kind', "case when f.mime like 'image/%' then 'image' when f.mime = 'application/pdf' then 'pdf' when f.mime like 'audio/%' then 'audio' when f.mime like 'video/%' then 'video' when f.mime like 'text/%' or f.mime like '%sheet%' or f.mime like '%word%' or f.mime like '%presentation%' then 'document' else 'other' end", list({ image: 'Pictures', pdf: 'PDFs', document: 'Documents', audio: 'Recordings', video: 'Videos', other: 'Other' })),
        col('file.folder', 'Folder', 'text', 'f.folder', { blank: 'No folder' }), flag('file.from_message', 'Came with a message', 'f.message_id is not null'), amount('file.megabytes', 'Size in MB', 'f.size / 1048576.0'), ...mate('file.member_id', 'Added by', DID('f.member_id', 'f.message_id is null')), ...all,
      ],
      metrics: [metric('files', 'Files', 'Files added in the range.', { op: 'count' }), metric('size', 'Size in MB', 'All files added in the range together.', { op: 'sum', field: 'file.megabytes' }, { better: null })],
    },
    {
      key: 'tags', label: 'Tags', noun: 'tags', mate: 'tag.member_id', description: 'Each time a tag was put on or taken off a contact. To count who has a tag right now, use contacts grouped by contact.tag_ids.', from: 'activities a', joins: people('a.contact_id'), base: "a.type in ('tag_added', 'tag_removed')", date: 'tag.at',
      cols: [col('tag.at', 'Changed on', 'date', 'a.created_at'), pick('tag.tag_id', 'Tag', "json_extract(a.meta, '$.tagId')", s.tags.map(t => ({ value: t.id, label: t.name })), { blank: 'Deleted tag' }), pick('tag.change', 'What happened', 'a.type', list({ tag_added: 'Put on', tag_removed: 'Taken off' })), pick('tag.by', 'By', 'a.actor', who), ...mate('tag.member_id', 'Teammate who did it', DID('a.member_id', HAND('a.actor'))), ...all],
      metrics: [metric('added', 'Tags added', 'Times a tag was put on someone.', { op: 'count', where: only(['tag.change', 'is', 'tag_added']) }), metric('removed', 'Tags removed', 'Times a tag was taken off someone.', { op: 'count', where: only(['tag.change', 'is', 'tag_removed']) }, { better: null })],
    },
    {
      key: 'activity', label: 'All activity', noun: 'things', mate: 'activity.member_id', description: 'Everything on the timelines: who did what and when, for you, automations and agents.', from: 'activities a', joins: people('a.contact_id'), date: 'activity.at',
      cols: [col('activity.at', 'Happened on', 'date', 'a.created_at'), pick('activity.type', 'What happened', 'a.type', list(EVENTS)), pick('activity.by', 'Who did it', by('a.actor'), who), ...mate('activity.member_id', 'Teammate who did it', DID('a.member_id', HAND('a.actor'))), ...all],
      metrics: [metric('things', 'Things done', 'Everything that was added to a timeline.', { op: 'count' }), metric('sent_for_you', 'Sent for you', 'Texts and emails sent by automations and AI agents rather than by you.', { op: 'count', where: only(['activity.type', 'includes_any', ['sms_sent', 'email_sent']], ['activity.by', 'includes_any', ['workflow', 'agent']]) })],
    },
  ]
}
